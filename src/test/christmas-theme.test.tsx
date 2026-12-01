import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChristmasTheme } from "@/components/holiday/ChristmasTheme";

describe("Isolated ChristmasTheme holiday overlay", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("plays the Santa welcome animation once per session, shows snow with pointer-events-none, and reveals the persistent top-right tree afterwards", () => {
    vi.useFakeTimers();
    render(<ChristmasTheme />);

    // Falling snow dots render immediately and never block clicks
    const snow = screen.getByTestId("christmas-snow");
    expect(snow.className).toContain("pointer-events-none");

    // Advance past the brief start delay (120ms) -> welcome animation runs, tree waits
    act(() => {
      vi.advanceTimersByTime(150);
    });
    const welcome = screen.getByTestId("christmas-welcome");
    expect(welcome).toBeTruthy();
    expect(welcome.textContent).toContain("Merry Christmas!");
    expect(window.sessionStorage.getItem("shadow:christmas-welcome-played")).toBe("1");
    expect(screen.queryByTestId("christmas-tree-badge")).toBeNull();

    // Advance past welcome duration (5500ms) -> welcome hides, top-right Christmas tree appears
    act(() => {
      vi.advanceTimersByTime(5600);
    });
    expect(screen.queryByTestId("christmas-welcome")).toBeNull();
    expect(screen.getByTestId("christmas-tree-badge")).toBeTruthy();

    // Unmount and remount in same session -> skips welcome animation and keeps tree + snow
    cleanup();
    render(<ChristmasTheme />);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId("christmas-welcome")).toBeNull();
    expect(screen.getByTestId("christmas-tree-badge")).toBeTruthy();
    expect(screen.getByTestId("christmas-snow")).toBeTruthy();
  });

  it("hides both the Christmas tree and falling snow when dismissed and persists preference across reloads", () => {
    window.sessionStorage.setItem("shadow:christmas-welcome-played", "1");
    render(<ChristmasTheme />);

    expect(screen.getByTestId("christmas-tree-badge")).toBeTruthy();
    expect(screen.getByTestId("christmas-snow")).toBeTruthy();

    fireEvent.click(screen.getByTestId("christmas-dismiss-btn"));

    expect(screen.queryByTestId("christmas-tree-badge")).toBeNull();
    expect(screen.queryByTestId("christmas-snow")).toBeNull();
    expect(window.localStorage.getItem("shadow:christmas-dismissed")).toBe("1");

    // Subsequent render stays hidden
    cleanup();
    render(<ChristmasTheme />);
    expect(screen.queryByTestId("christmas-tree-badge")).toBeNull();
    expect(screen.queryByTestId("christmas-snow")).toBeNull();
  });

  it("stops falling snow while watching a show and resumes falling after leaving the show", () => {
    window.sessionStorage.setItem("shadow:christmas-welcome-played", "1");
    const { rerender } = render(<ChristmasTheme pauseSnow={false} />);
    expect(screen.getByTestId("christmas-snow")).toBeTruthy();

    rerender(<ChristmasTheme pauseSnow={true} />);
    expect(screen.queryByTestId("christmas-snow")).toBeNull();

    rerender(<ChristmasTheme pauseSnow={false} />);
    expect(screen.getByTestId("christmas-snow")).toBeTruthy();
  });
});
