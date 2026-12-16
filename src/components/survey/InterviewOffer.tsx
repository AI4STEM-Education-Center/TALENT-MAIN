"use client";

import { ExternalLink, Gift, MessageSquare } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  interviewOfferNoticeText,
  interviewOfferPopupCopy,
  type InterviewOffer,
  type InterviewOfferPreview,
} from "@/lib/survey";

/**
 * Shown on a post-survey page (in-app modal and emailed link page) before
 * submission when an interview signup link is configured. Shows the dollar
 * amount only when compensation is set; never mentions compensation otherwise.
 */
export function InterviewOfferBanner({
  offer,
}: {
  offer: InterviewOfferPreview | InterviewOffer | null | undefined;
}) {
  const notice = interviewOfferNoticeText(offer);
  if (!notice) return null;
  const hasComp = Boolean(
    offer?.compensationCents && offer.compensationCents > 0,
  );
  return (
    <div className="flex items-start gap-2.5 rounded-md border border-primary/25 bg-primary/5 p-3 text-sm">
      {hasComp ? (
        <Gift className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      ) : (
        <MessageSquare
          className="mt-0.5 size-4 shrink-0 text-primary"
          aria-hidden
        />
      )}
      <p className="text-foreground">{notice}</p>
    </div>
  );
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

/**
 * Pop-up shown immediately after completing a post-survey when an interview
 * signup/booking link is configured on that form.
 */
export function InterviewOfferDialog({
  offer,
  open,
  onClose,
}: {
  offer: InterviewOffer | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!offer || !isSafeHttpUrl(offer.url)) return null;
  const copy = interviewOfferPopupCopy(offer);
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{copy.title}</DialogTitle>
            {copy.amount && (
              <Badge variant="secondary">{copy.amount} compensation</Badge>
            )}
          </div>
          <DialogDescription className="pt-1 text-sm leading-relaxed">
            {copy.description}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
          <Button asChild>
            <a href={offer.url} target="_blank" rel="noopener noreferrer">
              {copy.ctaLabel}
              <ExternalLink className="ml-1.5 size-4" aria-hidden />
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Inline fallback card shown on the public post-survey "Thank you!" screen so
 * dismissing the pop-up or reloading the page doesn't lose the signup link.
 */
export function InterviewOfferInlineCard({
  offer,
}: {
  offer: InterviewOffer | null;
}) {
  if (!offer || !isSafeHttpUrl(offer.url)) return null;
  const copy = interviewOfferPopupCopy(offer);
  return (
    <div className="mt-4 w-full max-w-md space-y-3 rounded-lg border border-primary/25 bg-primary/5 p-4 text-left">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">Optional follow-up interview</p>
        {copy.amount && (
          <Badge variant="secondary">{copy.amount} compensation</Badge>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{copy.description}</p>
      <Button asChild size="sm">
        <a href={offer.url} target="_blank" rel="noopener noreferrer">
          {copy.ctaLabel}
          <ExternalLink className="ml-1.5 size-4" aria-hidden />
        </a>
      </Button>
    </div>
  );
}
