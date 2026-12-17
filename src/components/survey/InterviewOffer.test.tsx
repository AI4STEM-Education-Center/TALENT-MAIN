// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InterviewOfferBanner,
  InterviewOfferDialog,
  InterviewOfferInlineCard,
} from "./InterviewOffer";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Compensation form offer components", () => {
  it("renders nothing when no compensation link is configured", async () => {
    await act(async () =>
      root.render(
        <>
          <InterviewOfferBanner offer={null} />
          <InterviewOfferInlineCard offer={null} />
          <InterviewOfferDialog offer={null} open onClose={() => {}} />
        </>,
      ),
    );
    expect(host.textContent).toBe("");
    expect(document.body.textContent).toBe("");
  });

  it("shows dollar compensation and compensation form CTA (never follow-up interview)", async () => {
    const offer = {
      url: "https://forms.cloud.microsoft/r/Z6qXaeVxR5",
      compensationCents: 1500,
    };
    await act(async () =>
      root.render(
        <>
          <InterviewOfferBanner offer={offer} />
          <InterviewOfferInlineCard offer={offer} emailed />
          <InterviewOfferDialog offer={offer} emailed open onClose={() => {}} />
        </>,
      ),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("$15 compensation");
    expect(text).toContain("Open compensation form");
    expect(text).toContain("emailed you a copy");
    expect(text).not.toMatch(/follow-up interview/i);
    const links = [...document.body.querySelectorAll("a")];
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const a of links) {
      expect(a.getAttribute("href")).toBe(offer.url);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toContain("noopener");
      expect(a.getAttribute("rel")).toContain("noreferrer");
    }
  });

  it("omits dollar figure when unset and omits emailed copy note when emailed=false", async () => {
    const offer = {
      url: "https://forms.cloud.microsoft/r/Z6qXaeVxR5",
      compensationCents: null,
    };
    await act(async () =>
      root.render(
        <>
          <InterviewOfferBanner offer={offer} />
          <InterviewOfferInlineCard offer={offer} emailed={false} />
          <InterviewOfferDialog
            offer={offer}
            emailed={false}
            open
            onClose={() => {}}
          />
        </>,
      ),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("Open compensation form");
    expect(text).not.toContain("$");
    expect(text).not.toContain("emailed you a copy");
    expect(text).not.toMatch(/follow-up interview/i);
    const links = [...document.body.querySelectorAll("a")];
    expect(links.length).toBeGreaterThanOrEqual(2);
  });
});
