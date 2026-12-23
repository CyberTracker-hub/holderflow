/** Milestones a block's receipt can carry (see GET /v1/tokens/:mint/blocks/:n). Labels only: they change nothing about the coin. */
export const MILESTONE: Record<string, { label: string; note: string }> = {
  FIRST_BLOCK: { label: "First block", note: "The first purchase this igloo's vault ever made." },
  BLOCK_10: { label: "10th block", note: "The tenth block this vault built." },
  BLOCK_50: { label: "50th block", note: "The fiftieth block this vault built." },
  BLOCK_100: { label: "100th block", note: "The hundredth block this vault built." },
  BLOCK_500: { label: "500th block", note: "The five hundredth block this vault built." },
  BLOCK_1000: { label: "1,000th block", note: "The thousandth block this vault built." },
  SUPPLY_1: { label: "1% of supply burned", note: "With this block the vault's own burns passed 1% of the registered supply." },
  SUPPLY_5: { label: "5% of supply burned", note: "With this block the vault's own burns passed 5% of the registered supply." },
  SUPPLY_10: { label: "10% of supply burned", note: "With this block the vault's own burns passed 10% of the registered supply." },
  LARGEST_BURN: { label: "Largest burn so far", note: "No block of this igloo has burned more." },
  RECORD_AT_THE_TIME: { label: "A record when it landed", note: "It burned more than any block before it. A later block has burned more since." },
};

/** The milestones of a block that this site knows how to name, in the order the API gave them. */
export const milestonesOf = (codes: string[] | undefined): Array<{ code: string; label: string; note: string }> => (codes ?? []).flatMap((code) => (MILESTONE[code] ? [{ code, ...MILESTONE[code] }] : []));
