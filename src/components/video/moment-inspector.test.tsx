// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MomentInspector } from "./moment-inspector";

it("keeps an unsaved note on the selected moment and resets sharing when switching moments", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const save = vi.fn(async () => true);
  const render = (id: string) =>
    act(async () =>
      root.render(
        <MomentInspector
          cue={{
            id,
            ordinal: 1,
            startMs: 0,
            endMs: 10000,
            transcript: "Spin",
            transcriptOrigin: "CAPTIONS",
            frameSeconds: [1],
            visualNotes: "1s: wheel",
            onScreenText: [],
            description: "A wheel spins",
            concepts: [],
          }}
          annotations={[]}
          match={null}
          canEdit
          saving={false}
          onPlay={vi.fn()}
          onSeek={vi.fn()}
          onSelectRange={vi.fn()}
          onAdd={save}
          onDelete={vi.fn()}
        />,
      ),
    );
  const note = () => host.querySelector("textarea")!;
  const scope = () =>
    Array.from(
      host.querySelectorAll<HTMLInputElement>('form input[type="checkbox"]'),
    );
  try {
    await render("a");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(note(), "Watch the wheel");
      note().dispatchEvent(new Event("input", { bubbles: true }));
      scope().forEach((box) => box.click());
    });
    await render("a");
    expect(note().value).toBe("Watch the wheel");
    expect(scope().map((box) => box.checked)).toEqual([true, true]);
    await render("b");
    expect(note().value).toBe("");
    expect(scope().map((box) => box.checked)).toEqual([false, false]);
    expect(save).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
