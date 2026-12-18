import { describe, it, expect } from "vitest";
import {
  isResearcherAdminPath,
  isResearcherAnnotationPath,
  RESEARCHER_ANNOTATION_NOTICE,
  RESEARCHER_VIEW_ONLY_NOTICE,
  researcherNotice,
} from "./researcher-access";

describe("isResearcherAdminPath", () => {
  it.each([
    "/admin",
    "/admin/",
    "/admin/users",
    "/admin/students",
    "/admin/students/stu1",
    "/admin/usage",
    "/admin/classes/c1/quizzes/q1/stats",
    "/admin/quizzes/q1",
    "/admin/materials/m1",
    "/admin/surveys/s1/responses",
    "/admin/consent",
    "/admin/research-pool",
    "/admin/research-email",
    "/admin/research-email/interview",
    "/admin/research-email/post-survey",
    "/admin/research-email/compensation",
    "/admin/post-survey-email",
    "/admin/research-pool/email",
    "/admin/resource-engagement",
    "/admin/session-replays",
    "/admin/session-replays/rec1",
    "/admin/coach-reviews",
    "/admin/logs",
  ])("allows the data page %s", (path) => {
    expect(isResearcherAdminPath(path)).toBe(true);
  });

  it.each([
    "/admin/ai-config",
    "/admin/email",
    "/admin/backup",
    "/admin/teacher-codes",
    "/admin/pressure-tests",
    "/admin/resources",
    "/admin/coach-export",
    "/admin/consent/forms",
    "/admin/consent/settings",
    "/admin/usersx",
    "/admin/logs-archive",
    "/teacher",
  ])("refuses %s", (path) => {
    expect(isResearcherAdminPath(path)).toBe(false);
  });
});

describe("researcherNotice", () => {
  it.each([
    "/admin/usage",
    "/admin/usage/",
    "/admin/students",
    "/admin/students/s1",
  ])("returns annotation notice for %s", (path) => {
    expect(isResearcherAnnotationPath(path)).toBe(true);
    expect(researcherNotice(path)).toBe(RESEARCHER_ANNOTATION_NOTICE);
  });

  it.each(["/admin", "/admin/users", "/admin/students-other", "/admin/usage2"])(
    "returns view-only notice for %s",
    (path) => {
      expect(isResearcherAnnotationPath(path)).toBe(false);
      expect(researcherNotice(path)).toBe(RESEARCHER_VIEW_ONLY_NOTICE);
    },
  );
});
