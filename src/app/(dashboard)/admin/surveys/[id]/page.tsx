"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAlert, useConfirm } from "@/components/ui/confirm-dialog";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Eye,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  DEFAULT_LIKERT_SCALE,
  formatUsdFromCents,
  interviewOfferEmailNoticeText,
  interviewOfferNoticeText,
  normalizeInterviewOffer,
  normalizeSurveyQuestions,
  questionTakesOptions,
  SURVEY_PERIODS,
  surveyFormLabel,
  SURVEY_QUESTION_TYPE_LABELS,
  SURVEY_QUESTION_TYPES,
  SURVEY_ROLE_LABELS,
  type InterviewOffer,
  type SurveyKind,
  type SurveyPeriod,
  type SurveyQuestion,
  type SurveyQuestionType,
  type SurveyRole,
} from "@/lib/survey";
import { SurveyFormView } from "@/components/survey/SurveyFormView";
import { InterviewOfferDialog } from "@/components/survey/InterviewOffer";
import { QuizPickerField } from "@/components/admin/surveys/QuizPickerField";
import { useAdminCanEdit } from "@/components/admin/use-admin-can-edit";

type FormDetail = {
  id: string;
  kind: SurveyKind;
  role: SurveyRole;
  period: number;
  promptInApp: boolean;
  promptStartedAt: string | null;
  periodLocked: boolean;
  requiredQuizIds: string[];
  interviewSignupUrl: string | null;
  interviewCompensationCents: number | null;
  title: string;
  description: string;
  questions: SurveyQuestion[];
  isEnabled: boolean;
  status: string;
  errorMessage: string | null;
  hasPdf: boolean;
  hasSourceText: boolean;
  responseCount: number;
};

function centsToDollarInput(cents: number | null | undefined): string {
  if (!cents || cents <= 0) return "";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

function newQuestion(type: SurveyQuestionType = "likert"): SurveyQuestion {
  return {
    id: `n${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`,
    type,
    text: "",
    help: "",
    options: type === "likert" ? [...DEFAULT_LIKERT_SCALE] : [],
    otherLabel: "",
    required: type !== "section",
  };
}

export default function SurveyEditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const alert = useAlert();
  const confirm = useConfirm();
  const [form, setForm] = useState<FormDetail | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [questions, setQuestions] = useState<SurveyQuestion[]>([]);
  const [requiredQuizIds, setRequiredQuizIds] = useState<string[]>([]);
  const [interviewSignupUrl, setInterviewSignupUrl] = useState("");
  const [hasCompensation, setHasCompensation] = useState(false);
  const [compensationDollars, setCompensationDollars] = useState("");
  const [previewOffer, setPreviewOffer] = useState<InterviewOffer | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);
  // Research scientists only ever see the read-only preview of the form.
  const canEdit = useAdminCanEdit();
  const showPreview = preview || !canEdit;

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/surveys/${id}`, { cache: "no-store" });
    if (!res.ok) {
      await alert({ title: "Survey not found" });
      return;
    }
    const data: FormDetail = await res.json();
    setForm(data);
    setTitle(data.title);
    setDescription(data.description);
    setQuestions(data.questions);
    setRequiredQuizIds(
      Array.isArray(data.requiredQuizIds) ? data.requiredQuizIds : [],
    );
    setInterviewSignupUrl(data.interviewSignupUrl ?? "");
    const hasComp = Boolean(
      data.interviewSignupUrl &&
      data.interviewCompensationCents &&
      data.interviewCompensationCents > 0,
    );
    setHasCompensation(hasComp);
    setCompensationDollars(
      hasComp ? centsToDollarInput(data.interviewCompensationCents) : "",
    );
    setDirty(false);
  }, [id, alert]);

  useEffect(() => {
    void load();
  }, [load]);

  const extracting = form?.status === "EXTRACTING";
  useEffect(() => {
    if (!extracting) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [extracting, load]);

  function update(index: number, patch: Partial<SurveyQuestion>) {
    setQuestions((prev) =>
      prev.map((q, i) => {
        if (i !== index) return q;
        const next = { ...q, ...patch };
        if (patch.type && patch.type !== q.type) {
          if (patch.type === "likert" && next.options.length < 2)
            next.options = [...DEFAULT_LIKERT_SCALE];
          if (!questionTakesOptions(patch.type)) next.options = [];
          if (patch.type === "section") next.required = false;
        }
        return next;
      }),
    );
    setDirty(true);
  }

  function move(index: number, delta: number) {
    setQuestions((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setDirty(true);
  }

  function removeAt(index: number) {
    setQuestions((prev) => prev.filter((_, i) => i !== index));
    setDirty(true);
  }

  function insertAfter(index: number, type: SurveyQuestionType) {
    setQuestions((prev) => {
      const next = [...prev];
      next.splice(index + 1, 0, newQuestion(type));
      return next;
    });
    setDirty(true);
  }

  async function save() {
    if (!form) return;
    const savedQuizIds = form.requiredQuizIds ?? [];
    const quizSelectionChanged =
      form.kind === "POST" &&
      form.role === "STUDENT" &&
      (savedQuizIds.length !== requiredQuizIds.length ||
        savedQuizIds.some((qid) => !requiredQuizIds.includes(qid)));
    if (quizSelectionChanged && form.promptStartedAt) {
      const ok = await confirm({
        title: "Update required quizzes for an active prompt?",
        description:
          "This post-survey's in-app prompt has already started. Changing the required quizzes changes which students see the mandatory pop-up and updates the eligible student count.",
        confirmText: "Save changes",
      });
      if (!ok) return;
    }

    const isStudentPost = form.kind === "POST" && form.role === "STUDENT";
    const offerPayload = isStudentPost
      ? {
          interviewSignupUrl: interviewSignupUrl.trim(),
          interviewCompensationDollars:
            interviewSignupUrl.trim() && hasCompensation
              ? compensationDollars.trim()
              : "",
        }
      : {};
    if (isStudentPost) {
      const checkOffer = normalizeInterviewOffer({
        url: interviewSignupUrl,
        compensationDollars: hasCompensation ? compensationDollars : "",
      });
      if (!checkOffer.ok) {
        await alert({
          title: "Invalid compensation form settings",
          description: checkOffer.error,
        });
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/admin/surveys/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          description,
          questions,
          ...(form.kind === "POST" && form.role === "STUDENT"
            ? { requiredQuizIds }
            : {}),
          ...offerPayload,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Could not save.");
      await load();
    } catch (error) {
      await alert({
        title: "Couldn't save",
        description: error instanceof Error ? error.message : "Unknown error.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function changePeriod(period: SurveyPeriod) {
    if (!form || period === form.period) return;
    if (form.isEnabled) {
      const ok = await confirm({
        title: `Move to ${surveyFormLabel("POST", period)}?`,
        description: `This survey is enabled, so any other enabled ${SURVEY_ROLE_LABELS[form.role].toLowerCase()} ${surveyFormLabel("POST", period).toLowerCase()} is turned off. Existing responses keep pointing at this form.`,
        confirmText: "Move",
      });
      if (!ok) return;
    }
    const res = await fetch(`/api/admin/surveys/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ period }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok)
      await alert({
        title: "Couldn't change the study period",
        description: data?.error ?? "Unknown error.",
      });
    await load();
  }

  async function reextract() {
    const ok = await confirm({
      title: "Convert the PDF again with AI?",
      description:
        "The current questions will be replaced by a fresh AI conversion of the uploaded PDF, and the survey will be disabled until you re-enable it.",
      confirmText: "Convert again",
    });
    if (!ok) return;
    const res = await fetch(`/api/admin/surveys/${id}/extract`, {
      method: "POST",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok)
      await alert({
        title: "Couldn't start conversion",
        description: data?.error ?? "Unknown error.",
      });
    await load();
  }

  if (!form)
    return (
      <div className="flex justify-center p-12 text-muted-foreground">
        <Loader2 className="mr-2 size-5 animate-spin" /> Loading…
      </div>
    );

  const isStudentPost = form.kind === "POST" && form.role === "STUDENT";
  const normalizedDraftOffer = isStudentPost
    ? normalizeInterviewOffer({
        url: interviewSignupUrl,
        compensationDollars: hasCompensation ? compensationDollars : "",
      })
    : { ok: true as const, url: null, compensationCents: null };
  const draftOffer: InterviewOffer | null =
    normalizedDraftOffer.ok && normalizedDraftOffer.url
      ? {
          url: normalizedDraftOffer.url,
          compensationCents: normalizedDraftOffer.compensationCents,
        }
      : null;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/admin/surveys"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> Surveys
          </Link>
          <h1 className="text-2xl font-bold">
            {SURVEY_ROLE_LABELS[form.role]}{" "}
            {surveyFormLabel(form.kind, form.period).toLowerCase()}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {form.isEnabled ? (
              <Badge>Enabled</Badge>
            ) : (
              <Badge variant="outline">Disabled</Badge>
            )}
            <Badge variant="secondary">{form.responseCount} responses</Badge>
            {form.promptInApp && (
              <Badge variant="secondary">Prompting in app</Badge>
            )}
            {form.kind === "POST" && !canEdit && (
              <Badge variant="outline">
                {surveyFormLabel("POST", form.period)}
              </Badge>
            )}
            {form.kind === "POST" && canEdit && (
              <Select
                value={String(form.period)}
                onValueChange={(v) =>
                  void changePeriod(Number(v) as SurveyPeriod)
                }
                disabled={extracting || form.periodLocked}
              >
                <SelectTrigger
                  className="h-7 w-48 text-xs"
                  aria-label="Study period"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SURVEY_PERIODS.map((p) => (
                    <SelectItem key={p} value={String(p)}>
                      {surveyFormLabel("POST", p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {form.kind === "POST" && form.periodLocked && (
            <p className="max-w-xl text-xs text-muted-foreground">
              The study period is locked because this survey already has
              responses, emailed links or an in-app prompt. To survey the next
              period, create a new post-survey for it.
            </p>
          )}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {form.hasSourceText && form.responseCount === 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={reextract}
                disabled={extracting}
              >
                <Sparkles className="size-4" /> Convert PDF again
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPreview((p) => !p)}
            >
              <Eye className="size-4" /> {preview ? "Edit" : "Preview"}
            </Button>
            <Button
              size="sm"
              onClick={save}
              disabled={!dirty || saving || extracting}
            >
              {saving ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Save className="size-4" />
              )}
              Save
            </Button>
          </div>
        )}
      </div>

      {extracting && (
        <Card>
          <CardContent className="flex items-center gap-2 py-4 text-sm">
            <Loader2 className="size-4 animate-spin" /> Converting the PDF with
            AI — this usually takes under a minute.
          </CardContent>
        </Card>
      )}
      {form.errorMessage && !extracting && (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          {form.errorMessage}
        </p>
      )}
      {form.responseCount > 0 && (
        <p className="rounded-md border p-3 text-sm text-muted-foreground">
          This survey already has responses. Answers are stored per question, so
          fixing wording is safe, but removing or changing the meaning of a
          question affects how existing responses read in the export.
        </p>
      )}

      {showPreview ? (
        <Card>
          <CardContent className="pt-6">
            <SurveyFormView
              form={{
                id: form.id,
                title,
                description,
                questions: normalizeSurveyQuestions(questions),
                interviewOfferPreview: draftOffer
                  ? { compensationCents: draftOffer.compensationCents }
                  : null,
              }}
              interviewDefaultEmail={form.kind === "PRE" ? "" : undefined}
              submitLabel="Submit (preview — nothing is saved)"
              onSubmit={async () => {
                if (draftOffer) {
                  setPreviewOffer(draftOffer);
                  return { ok: true };
                }
                await alert({
                  title: "Looks good",
                  description:
                    "All required questions are answered. Nothing was saved — this is a preview.",
                });
                return { ok: true };
              }}
            />
            <InterviewOfferDialog
              offer={previewOffer}
              emailed
              open={previewOffer !== null}
              onClose={() => setPreviewOffer(null)}
            />
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="space-y-4 pt-6">
              <div className="space-y-1">
                <Label htmlFor="survey-title">Title</Label>
                <Input
                  id="survey-title"
                  value={title}
                  maxLength={200}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="survey-description">Introduction</Label>
                <Textarea
                  id="survey-description"
                  rows={3}
                  value={description}
                  maxLength={4000}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setDirty(true);
                  }}
                />
              </div>
              {form.kind === "PRE" && (
                <p className="text-xs text-muted-foreground">
                  Every pre-survey automatically ends with the follow-up
                  interview contact section (email opt-in, research purposes
                  only). Don&apos;t add one here.
                </p>
              )}
            </CardContent>
          </Card>

          {isStudentPost && (
            <Card>
              <CardContent className="space-y-5 pt-6">
                <div className="space-y-3">
                  <div>
                    <h2 className="text-base font-semibold">
                      Post-survey compensation form &amp; amount
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Optional. When a compensation form link is set, students
                      see a notice on the survey page and in post-survey emails,
                      a pop-up with the link opens immediately after they
                      submit, and a copy of the link is emailed to them
                      automatically. Leave the link blank for no compensation
                      and no mention.
                    </p>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="interview-signup-url">
                      Compensation form link (optional)
                    </Label>
                    <Input
                      id="interview-signup-url"
                      type="url"
                      placeholder="https://forms.cloud.microsoft/r/..."
                      value={interviewSignupUrl}
                      maxLength={2000}
                      onChange={(e) => {
                        const next = e.target.value;
                        setInterviewSignupUrl(next);
                        if (!next.trim()) {
                          setHasCompensation(false);
                          setCompensationDollars("");
                        }
                        setDirty(true);
                      }}
                    />
                  </div>
                  {interviewSignupUrl.trim() && (
                    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="size-4"
                          checked={hasCompensation}
                          onChange={(e) => {
                            setHasCompensation(e.target.checked);
                            if (!e.target.checked) setCompensationDollars("");
                            setDirty(true);
                          }}
                        />
                        Specify compensation dollar amount
                      </label>
                      {hasCompensation && (
                        <div className="max-w-xs space-y-1 pl-6">
                          <Label
                            htmlFor="interview-comp-dollars"
                            className="text-xs"
                          >
                            Dollar amount (USD)
                          </Label>
                          <div className="relative">
                            <span className="pointer-events-none absolute left-3 top-2 text-sm text-muted-foreground">
                              $
                            </span>
                            <Input
                              id="interview-comp-dollars"
                              type="text"
                              inputMode="decimal"
                              placeholder="15"
                              className="pl-7"
                              value={compensationDollars}
                              onChange={(e) => {
                                setCompensationDollars(e.target.value);
                                setDirty(true);
                              }}
                            />
                          </div>
                        </div>
                      )}
                      {!normalizedDraftOffer.ok ? (
                        <p className="text-xs text-destructive">
                          {normalizedDraftOffer.error}
                        </p>
                      ) : draftOffer ? (
                        <div className="space-y-1 pt-1 text-xs text-muted-foreground">
                          <p>
                            <span className="font-medium text-foreground">
                              Survey page notice:
                            </span>{" "}
                            {interviewOfferNoticeText(draftOffer)}
                          </p>
                          <p>
                            <span className="font-medium text-foreground">
                              Email notice:
                            </span>{" "}
                            {interviewOfferEmailNoticeText(draftOffer)}
                          </p>
                          {!formatUsdFromCents(
                            draftOffer.compensationCents,
                          ) && (
                            <p className="italic">
                              No dollar amount set — the compensation form link
                              will be shown without a dollar figure.
                            </p>
                          )}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>

                <QuizPickerField
                  idPrefix="survey-required-quizzes"
                  label="Required completed quizzes (optional)"
                  description="When one or more quizzes are selected, only students who completed at least one selected quiz (including alternative retakes) will receive this post-survey pop-up or post-survey emails. Leave unchecked to include all eligible students."
                  selectedIds={requiredQuizIds}
                  onChange={(next) => {
                    setRequiredQuizIds(next);
                    setDirty(true);
                  }}
                />
              </CardContent>
            </Card>
          )}

          {questions.length === 0 && (
            <Button variant="outline" onClick={() => insertAfter(-1, "likert")}>
              <Plus className="size-4" /> Add the first question
            </Button>
          )}

          <div className="space-y-3">
            {questions.map((q, index) => (
              <QuestionEditor
                key={q.id}
                question={q}
                index={index}
                total={questions.length}
                onChange={(patch) => update(index, patch)}
                onMove={(delta) => move(index, delta)}
                onRemove={() => removeAt(index)}
                onInsert={(type) => insertAfter(index, type)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function QuestionEditor({
  question: q,
  index,
  total,
  onChange,
  onMove,
  onRemove,
  onInsert,
}: {
  question: SurveyQuestion;
  index: number;
  total: number;
  onChange: (patch: Partial<SurveyQuestion>) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
  onInsert: (type: SurveyQuestionType) => void;
}) {
  const takesOptions = questionTakesOptions(q.type);
  return (
    <Card className={q.type === "section" ? "border-dashed" : undefined}>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={q.type}
            onValueChange={(v) => onChange({ type: v as SurveyQuestionType })}
          >
            <SelectTrigger className="w-56" aria-label="Question type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SURVEY_QUESTION_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {SURVEY_QUESTION_TYPE_LABELS[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {q.type !== "section" && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                checked={q.required}
                onChange={(e) => onChange({ required: e.target.checked })}
              />
              Required
            </label>
          )}
          <div className="ml-auto flex gap-1">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Move up"
              disabled={index === 0}
              onClick={() => onMove(-1)}
            >
              <ArrowUp className="size-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Move down"
              disabled={index === total - 1}
              onClick={() => onMove(1)}
            >
              <ArrowDown className="size-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Delete question"
              onClick={onRemove}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>

        <Textarea
          aria-label={q.type === "section" ? "Heading" : "Question"}
          placeholder={
            q.type === "section" ? "Section heading" : "Question text"
          }
          rows={2}
          value={q.text}
          maxLength={2000}
          onChange={(e) => onChange({ text: e.target.value })}
        />
        <Input
          aria-label="Help text"
          placeholder={
            q.type === "section"
              ? "Instructions shown under the heading (optional)"
              : "Help text (optional)"
          }
          value={q.help}
          maxLength={2000}
          onChange={(e) => onChange({ help: e.target.value })}
        />

        {takesOptions && (
          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">Options — one per line</Label>
              <Textarea
                rows={Math.max(3, q.options.length + 1)}
                value={q.options.join("\n")}
                onChange={(e) =>
                  onChange({ options: e.target.value.split("\n") })
                }
              />
            </div>
            {q.type !== "likert" && (
              <div className="space-y-1">
                <Label className="text-xs">
                  Write-in option (e.g. “Other”) — leave blank for none
                </Label>
                <Input
                  value={q.otherLabel}
                  maxLength={300}
                  onChange={(e) => onChange({ otherLabel: e.target.value })}
                />
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2 border-t pt-3">
          <span className="text-xs text-muted-foreground">Insert below:</span>
          {(["likert", "single", "textarea", "section"] as const).map((t) => (
            <Button
              key={t}
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => onInsert(t)}
            >
              <Plus className="size-3" /> {SURVEY_QUESTION_TYPE_LABELS[t]}
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
