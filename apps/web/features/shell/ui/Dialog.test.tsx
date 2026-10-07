import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      {open ? (
        <Dialog title="Settings" onClose={() => setOpen(false)}>
          <input aria-label="first" />
        </Dialog>
      ) : null}
    </>
  );
}

describe("Dialog", () => {
  it("moves focus inside, traps Tab, closes on Escape and returns focus", async () => {
    const u = userEvent.setup();
    renderWithProviders(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await u.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Settings" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByLabelText("first")).toHaveFocus();
    await u.tab();
    expect(screen.getByRole("button", { name: "Fermer" })).toHaveFocus();
    await u.tab();
    expect(screen.getByLabelText("first")).toHaveFocus();
    await u.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
