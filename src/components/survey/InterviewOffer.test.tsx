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

describe("InterviewOffer components", () => {
  it("renders nothing when no offer is configured", async () => {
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

  it("shows dollar compensation in banner, inline card, and popup when set", async () => {
    const offer = {
      url: "https://forms.cloud.microsoft/r/Z6qXaeVxR5",
      compensationCents: 1500,
    };
    await act(async () =>
      root.render(
        <>
          <InterviewOfferBanner offer={offer} />
          <InterviewOfferInlineCard offer={offer} />
          <InterviewOfferDialog offer={offer} open onClose={() => {}} />
        </>,
      ),
    );
    expect(document.body.textContent).toContain("$15 compensation");
    const links = [...document.body.querySelectorAll("a")];
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const a of links) {
      expect(a.getAttribute("href")).toBe(offer.url);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toContain("noopener");
      expect(a.getAttribute("rel")).toContain("noreferrer");
    }
  });

  it("never mentions compensation or dollars when compensation is unset", async () => {
    const offer = {
      url: "https://forms.cloud.microsoft/r/Z6qXaeVxR5",
      compensationCents: null,
    };
    await act(async () =>
      root.render(
        <>
          <InterviewOfferBanner offer={offer} />
          <InterviewOfferInlineCard offer={offer} />
          <InterviewOfferDialog offer={offer} open onClose={() => {}} />
        </>,
      ),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("follow-up interview");
    expect(text).not.toMatch(/compensation|\$/i);
    const links = [...document.body.querySelectorAll("a")];
    expect(links.length).toBeGreaterThanOrEqual(2);
  });
});
