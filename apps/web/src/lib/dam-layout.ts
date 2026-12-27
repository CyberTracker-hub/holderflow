/**
 * Where each log of a dam is drawn. Pure geometry, so the drawing and its tests agree.
 *
 * The dam is seen from downstream, as on a working drawing: a valley between two banks, courses
 * of logs laid from the river bed upward. One log is one permanent section until there are more
 * sections than the drawing has room for; then one log stands for several, and says so.
 */

export interface Valley {
  /** Width and height of the drawing. */
  width: number;
  height: number;
  /** Top of both banks. */
  crestY: number;
  /** River bed. */
  bedY: number;
  /** Where the left bank starts to fall, and where it meets the bed. The right bank mirrors `rightTopX`/`rightBedX`. */
  leftTopX: number;
  leftBedX: number;
  rightTopX: number;
  rightBedX: number;
  courseHeight: number;
  /** Longest a log is drawn. */
  logLength: number;
}

export const VALLEY: Valley = { width: 720, height: 460, crestY: 132, bedY: 402, leftTopX: 96, leftBedX: 222, rightTopX: 624, rightBedX: 498, courseHeight: 27, logLength: 78 };
/** A narrower, steeper valley for a phone, so that logs stay large enough to press. */
export const PHONE_VALLEY: Valley = { width: 400, height: 380, crestY: 118, bedY: 336, leftTopX: 34, leftBedX: 104, rightTopX: 366, rightBedX: 296, courseHeight: 30, logLength: 66 };
/** The same valley on a wide sheet: longer banks on both sides, so the drawing fills a desktop page without growing taller. */
export const WIDE_VALLEY: Valley = { width: 1180, height: 460, crestY: 132, bedY: 402, leftTopX: 326, leftBedX: 452, rightTopX: 854, rightBedX: 728, courseHeight: 27, logLength: 78 };

export interface Slot {
  index: number;
  course: number;
  x: number;
  y: number;
  length: number;
}

export const bankX = (v: Valley, y: number, side: "left" | "right"): number => {
  const t = (y - v.crestY) / (v.bedY - v.crestY);
  return side === "left" ? v.leftTopX + (v.leftBedX - v.leftTopX) * t : v.rightTopX + (v.rightBedX - v.rightTopX) * t;
};

/** Every place a log can go, bottom course first. `skipCourses` leaves room for the ice blocks of a coin from before DAM. */
export function slotsOf(v: Valley = VALLEY, skipCourses = 0, maxCourses = 8): Slot[] {
  const slots: Slot[] = [];
  for (let course = skipCourses; course < maxCourses; course++) {
    const y = v.bedY - v.courseHeight * course - v.courseHeight / 2;
    // Logs reach a little into both banks.
    const left = bankX(v, y, "left") - 10;
    const right = bankX(v, y, "right") + 10;
    const count = Math.max(1, Math.round((right - left) / v.logLength));
    const length = (right - left) / count;
    // Alternate courses are laid from the other bank, as stacked timber is.
    const order = Array.from({ length: count }, (_, i) => (course % 2 === 0 ? i : count - 1 - i));
    for (const i of order) slots.push({ index: slots.length, course, x: left + length * i, y, length });
  }
  return slots;
}

export interface LaidLog<T> {
  slot: Slot;
  /** The sections this log stands for: one, or several when the dam is drawn grouped. */
  items: T[];
}

/** Lays sections into slots in the order they were built. Returns the logs, the empty slots that follow, and how many sections one log stands for. */
export function layDam<T>(sections: T[], v: Valley = VALLEY, skipCourses = 0): { logs: Array<LaidLog<T>>; next: Slot[]; perLog: number; capacity: number } {
  const slots = slotsOf(v, skipCourses);
  const capacity = slots.length;
  const perLog = Math.max(1, Math.ceil(sections.length / capacity));
  const logs: Array<LaidLog<T>> = [];
  for (let i = 0; i < sections.length; i += perLog) logs.push({ slot: slots[logs.length]!, items: sections.slice(i, i + perLog) });
  return { logs, next: slots.slice(logs.length, logs.length + 3), perLog, capacity };
}

/** The Reservoir's water level on the drawing, between 0 (the river as it was) and 1 (to the crest). Rises with the logarithm of the amount, so small and large reservoirs both read. */
export function waterLevel(reservoir: bigint, unit: bigint = 1_000_000_000n): number {
  if (reservoir <= 0n) return 0;
  const whole = Number((reservoir * 1000n) / unit) / 1000;
  return Math.max(0.08, Math.min(1, Math.log10(1 + whole * 4) / 3));
}
