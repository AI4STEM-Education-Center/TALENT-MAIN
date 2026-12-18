/**
 * Replay the 25 frozen platform requests through TALENT's real search path
 * (scoped FTS5 + model-host vectors + local Qwen4 rerank + support check) and
 * score first/top-3 playable containment against the frozen gold intervals.
 *
 *   npx tsx scripts/video-demo/replay-benchmark.ts [--no-models]
 *
 * Needs the seeded demo DB (npm run seed:video-demo). The search service and
 * Qwen4 are optional; missing paths are reported, not faked.
 */
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { searchVideoClips, pickStudentCard } from "@/lib/video/search";
import type { VideoScope } from "@/lib/video/access";

const PILOT = path.join(process.cwd(), "scripts/video-pilot");

function csv(file: string): Record<string, string>[] {
  const [head, ...rows] = fs
    .readFileSync(path.join(PILOT, file), "utf8")
    .trim()
    .split("\n");
  const cols = head.split(",");
  return rows.map((line) => {
    const out: string[] = [];
    let cur = "";
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === "," && !q) {
        out.push(cur);
        cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return Object.fromEntries(cols.map((c, i) => [c, out[i] ?? ""]));
  });
}

async function main() {
  const skipModels = process.argv.includes("--no-models");
  const cls = await prisma.class.findFirstOrThrow({
    where: { name: "Physics 101 · Forces & Motion" },
  });
  const sources = await prisma.videoSource.findMany({
    where: { material: { classLinks: { some: { classId: cls.id } } } },
    include: {
      material: true,
      revisions: { orderBy: { number: "desc" }, take: 1 },
    },
  });
  // Staff scope over all three (the benchmark treated all as approved).
  const scope: VideoScope = {
    audience: "STAFF",
    classId: "benchmark-no-class-annotations",
    revisions: sources.map((s) => ({
      revisionId: s.revisions[0].id,
      materialId: s.materialId,
      sourceId: s.id,
      youtubeId: s.youtubeId,
      title: s.material.title ?? "",
      durationMs: s.durationMs,
      indexVersion: s.revisions[0].indexVersion,
      dataOrigin: s.dataOrigin,
      published: true,
    })),
  };
  const gold = new Map(
    [...csv("gold.csv"), ...csv("benchmark/extra.csv")].map((g) => [g.id, g]),
  );
  const cases = csv("benchmark/platform/cases.csv");
  let pos = 0,
    hit1 = 0,
    hit3 = 0,
    negCards = 0,
    neg = 0;
  const times: number[] = [];
  for (const c of cases) {
    const g = gold.get(c.id)!;
    const r = await searchVideoClips({
      scope,
      query: c.request,
      context: c.concept,
      surface: "teacher",
      skipModels,
    });
    times.push(r.diagnostics.totalMs);
    const negative = !g.video;
    if (negative) {
      neg++;
      const card = pickStudentCard(r);
      if (card) negCards++;
      console.log(
        `${c.id.padEnd(4)} negative  card=${card ? "SHOWN" : "none"}  support=${r.candidates[0]?.support?.status ?? "-"}`,
      );
      continue;
    }
    pos++;
    const s = Number(g.start) * 1000,
      e = Number(g.end) * 1000;
    const ok = (i: number) => {
      const x = r.candidates[i];
      return (
        !!x &&
        x.youtubeId === g.video &&
        x.playback.startMs <= s &&
        x.playback.endMs >= e
      );
    };
    const h1 = ok(0);
    const h3 = h1 || ok(1) || ok(2);
    hit1 += Number(h1);
    hit3 += Number(h3);
    const top = r.candidates[0];
    console.log(
      `${c.id.padEnd(4)} ${h1 ? "HIT " : h3 ? "top3" : "MISS"}  gold ${g.start}-${g.end}s  first ${top ? `${top.playback.startMs / 1000}-${top.playback.endMs / 1000}s ${top.youtubeId}` : "-"}  ` +
        `rerank=${r.diagnostics.rerank.status} enc=${r.diagnostics.encoder} support=${top?.support?.status ?? "-"} ${r.diagnostics.totalMs}ms`,
    );
  }
  times.sort((a, b) => a - b);
  const p = (q: number) =>
    times[Math.min(times.length - 1, Math.floor(q * times.length))];
  console.log(
    `\nfirst playable hit ${hit1}/${pos}, top-3 ${hit3}/${pos}, negatives with a student card ${negCards}/${neg}, p50 ${p(0.5)} ms, p95 ${p(0.95)} ms`,
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
