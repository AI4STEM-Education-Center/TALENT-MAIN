import Database from "better-sqlite3";
import { prisma } from "@/lib/prisma";
import { resolveDatabaseUrl } from "@/lib/db-url";
import { ftsMatchExpression } from "./core";

/**
 * Rebuildable SQLite FTS5 index for video search, kept in a SIBLING file
 * (`<db>.video-fts.db`) so Prisma never sees FTS shadow tables (a `db push`
 * would otherwise want to drop them) and so it can be deleted and rebuilt
 * from Prisma rows at any time — after a restore, for instance.
 *
 * Rows:
 *   kind "segment"  the approved window body (shared by every granting class)
 *   kind "note"     an annotation's text (synonym, note, correction). classId
 *                   "" = shared, else only that class; audience "STAFF" rows
 *                   are never matched for a student search.
 *
 * A revision is (re)indexed whenever its indexVersion differs from the one
 * recorded here. Filtering by revision, class and audience happens inside the
 * MATCH query, before any LIMIT — an inaccessible row can never take a slot.
 */

export function deriveFtsPath(mainDbPath: string): string {
  if (mainDbPath === ":memory:" || mainDbPath === "file::memory:")
    return ":memory:";
  return mainDbPath.endsWith(".db")
    ? `${mainDbPath.slice(0, -3)}.video-fts.db`
    : `${mainDbPath}.video-fts.db`;
}

let _db: Database.Database | null = null;

function db(): Database.Database {
  if (_db) return _db;
  const url = resolveDatabaseUrl();
  const main = url.startsWith("file:") ? url.slice(5) : url;
  const conn = new Database(deriveFtsPath(main));
  conn.pragma("journal_mode = WAL");
  conn.exec(`
    CREATE TABLE IF NOT EXISTS indexed_revision(
      revision_id TEXT PRIMARY KEY, index_version INTEGER NOT NULL, rows INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS video_text USING fts5(
      body, revision_id UNINDEXED, segment_id UNINDEXED, class_id UNINDEXED,
      audience UNINDEXED, kind UNINDEXED,
      tokenize='porter unicode61'
    );
  `);
  _db = conn;
  return conn;
}

/** For tests: point at a fresh in-memory index. */
export function _resetFtsForTests() {
  _db?.close();
  _db = null;
}

type RevisionRef = { revisionId: string; indexVersion: number };

/** Reindex any revision whose recorded indexVersion is stale or missing. */
export async function ensureIndexed(revisions: RevisionRef[]): Promise<void> {
  if (revisions.length === 0) return;
  const conn = db();
  const known = new Map<string, number>(
    (
      conn
        .prepare(
          `SELECT revision_id, index_version FROM indexed_revision WHERE revision_id IN (${revisions
            .map(() => "?")
            .join(",")})`,
        )
        .all(...revisions.map((r) => r.revisionId)) as {
        revision_id: string;
        index_version: number;
      }[]
    ).map((r) => [r.revision_id, r.index_version]),
  );
  for (const r of revisions) {
    if (known.get(r.revisionId) === r.indexVersion) continue;
    await reindexRevision(r.revisionId);
  }
}

export async function reindexRevision(revisionId: string): Promise<number> {
  const revision = await prisma.videoRevision.findUnique({
    where: { id: revisionId },
    select: {
      indexVersion: true,
      segments: {
        select: { id: true, body: true, startMs: true, endMs: true },
        orderBy: { ordinal: "asc" },
      },
      annotations: {
        where: {
          status: "APPROVED",
          kind: { in: ["NOTE", "SYNONYM", "CORRECTION"] },
        },
        select: {
          body: true,
          classId: true,
          visibility: true,
          startMs: true,
          endMs: true,
          kind: true,
        },
      },
    },
  });
  const conn = db();
  const rows: [string, string, string, string, string, string][] = [];
  if (revision) {
    for (const s of revision.segments) {
      rows.push([s.body, revisionId, s.id, "", "ALL", "segment"]);
    }
    for (const a of revision.annotations) {
      if (!a.body.trim()) continue;
      // Attach the note to every window it overlaps.
      for (const s of revision.segments) {
        if (a.startMs < s.endMs && s.startMs < a.endMs) {
          rows.push([
            a.body,
            revisionId,
            s.id,
            a.classId ?? "",
            a.visibility === "STUDENT" ? "ALL" : "STAFF",
            "note",
          ]);
        }
      }
    }
  }
  const tx = conn.transaction(() => {
    conn
      .prepare("DELETE FROM video_text WHERE revision_id = ?")
      .run(revisionId);
    const ins = conn.prepare(
      "INSERT INTO video_text(body, revision_id, segment_id, class_id, audience, kind) VALUES (?,?,?,?,?,?)",
    );
    for (const row of rows) ins.run(...row);
    if (revision) {
      conn
        .prepare(
          "INSERT INTO indexed_revision(revision_id, index_version, rows) VALUES (?,?,?) ON CONFLICT(revision_id) DO UPDATE SET index_version=excluded.index_version, rows=excluded.rows",
        )
        .run(revisionId, revision.indexVersion, rows.length);
    } else {
      conn
        .prepare("DELETE FROM indexed_revision WHERE revision_id = ?")
        .run(revisionId);
    }
  });
  tx();
  return rows.length;
}

/** Drop a revision's rows (deletion / revocation). */
export function removeRevisionFromFts(revisionId: string) {
  const conn = db();
  conn.prepare("DELETE FROM video_text WHERE revision_id = ?").run(revisionId);
  conn
    .prepare("DELETE FROM indexed_revision WHERE revision_id = ?")
    .run(revisionId);
}

export type FtsHit = {
  segmentId: string;
  revisionId: string;
  rank: number;
  /** Terms that actually matched this window (for "why it matched"). */
  snippet: string;
  viaNote: boolean;
};

/**
 * BM25-ranked windows for a query, restricted to the given revisions, the
 * class (shared rows + that class's rows) and audience. Best row per window.
 */
export function ftsSearch(
  query: string,
  opts: {
    revisionIds: string[];
    classId: string;
    audience: "STAFF" | "STUDENT";
    limit?: number;
  },
): FtsHit[] {
  const expr = ftsMatchExpression(query);
  if (!expr || opts.revisionIds.length === 0) return [];
  const conn = db();
  const placeholders = opts.revisionIds.map(() => "?").join(",");
  const audienceClause =
    opts.audience === "STUDENT" ? "AND audience = 'ALL'" : "";
  const rows = conn
    .prepare(
      `SELECT segment_id, revision_id, kind, rank,
              snippet(video_text, 0, '[', ']', '…', 14) AS snip
         FROM video_text
        WHERE video_text MATCH ?
          AND revision_id IN (${placeholders})
          AND (class_id = '' OR class_id = ?)
          ${audienceClause}
        ORDER BY rank, rowid
        LIMIT 200`,
    )
    .all(expr, ...opts.revisionIds, opts.classId) as {
    segment_id: string;
    revision_id: string;
    kind: string;
    rank: number;
    snip: string;
  }[];
  const seen = new Map<string, FtsHit>();
  for (const r of rows) {
    const existing = seen.get(r.segment_id);
    if (existing) {
      if (r.kind === "note") existing.viaNote = true;
      continue;
    }
    seen.set(r.segment_id, {
      segmentId: r.segment_id,
      revisionId: r.revision_id,
      rank: seen.size + 1,
      snippet: r.snip,
      viaNote: r.kind === "note",
    });
  }
  return [...seen.values()].slice(0, opts.limit ?? 10);
}

/** Pull the bracketed matched terms out of an FTS snippet. */
export function matchedTerms(snippet: string): string[] {
  const out = new Set<string>();
  for (const m of snippet.matchAll(/\[([^\]]+)\]/g))
    out.add(m[1].toLowerCase());
  return [...out];
}
