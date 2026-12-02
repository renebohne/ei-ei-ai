/**
 * Shared value types for the SVG import pipeline (issue 019).
 *
 * Pure data — no behavior, no DOM. Every stage of `src/svg` (matrix, path,
 * shapes, import) computes over these shapes in plain functions, which is
 * what keeps the pipeline unit-testable without a rendering DOM
 * (AGENTS.md architecture rule).
 */

/** A point in the coordinate space of the stage that produced it. */
export interface Point {
  x: number;
  y: number;
}

/**
 * Curve-flattening options.
 *
 * `tolerance` is the SAGITTA contract (issue 019): the maximum deviation
 * between the true curve and its sampled polyline, measured in the units
 * of the input geometry — user units for path data, object millimeters at
 * the import stage.
 */
export interface ToleranceOptions {
  tolerance: number;
}
