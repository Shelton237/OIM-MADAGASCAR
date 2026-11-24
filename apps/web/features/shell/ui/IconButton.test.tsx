import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IconButton } from "./Button";
import { TrashGlyph } from "./Glyph";

describe("IconButton", () => {
  it("shows only the icon but keeps the full label as accessible name and tooltip", () => {
    render(
      <IconButton variant="danger" label="Supprimer BEFIANA">
        <TrashGlyph />
      </IconButton>,
    );
    const button = screen.getByRole("button", { name: "Supprimer BEFIANA" });
    expect(button).toHaveAttribute("title", "Supprimer BEFIANA");
    expect(button).toHaveAttribute("data-variant", "danger");
    expect(button).toHaveTextContent("");
  });
});
