/** The igloo drawing's geometry, shared by the page (a client component) and the share card (rendered on the server). */
export const GROUND = 214;
export const CX = 200;
export const RX = 176;
export const RY = 186;
const COURSE = 40;
const GAP = 5;
export const DOOR = 46;

/** The places a block can go: four courses of a dome and a cap, laid bottom-up, left to right. */
export const SLOTS: Array<{ x: number; y: number; w: number; h: number }> = (() => {
  const slots: Array<{ x: number; y: number; w: number; h: number }> = [];
  const halfWidth = (height: number) => RX * Math.sqrt(1 - (height / RY) ** 2);
  for (let course = 0; course < 4; course++) {
    const w = halfWidth(course * COURSE + COURSE / 2);
    const y = GROUND - (course + 1) * COURSE;
    // The doorway takes the middle of the two lowest courses.
    const spans: Array<[number, number]> = course < 2 ? [[CX - w, CX - DOOR - 4], [CX + DOOR + 4, CX + w]] : [[CX - w, CX + w]];
    for (const [from, to] of spans) {
      const count = Math.max(1, Math.round((to - from) / 64));
      const width = (to - from) / count;
      for (let i = 0; i < count; i++) slots.push({ x: from + i * width + GAP / 2, y: y + GAP / 2, w: width - GAP, h: COURSE - GAP });
    }
  }
  const cap = halfWidth(4 * COURSE + 10);
  const top = GROUND - 4 * COURSE - 22 + GAP / 2;
  slots.push({ x: CX - cap + GAP / 2, y: top, w: cap - GAP, h: 22 - GAP }, { x: CX + GAP / 2, y: top, w: cap - GAP, h: 22 - GAP });
  return slots;
})();

export const IGLOO_SLOTS = SLOTS.length;

export const DOME = `M${CX - RX} ${GROUND}A${RX} ${RY} 0 0 1 ${CX + RX} ${GROUND}Z`;
