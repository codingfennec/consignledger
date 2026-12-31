// Pure item lifecycle state machine — no DB, no money math.
// received → graded → priced → listed → sold | returned | markdown
// Markdown re-lists (markdown → listed) or sells; a sale can be returned.
// 'returned' is terminal. Every pair not listed here is illegal.

export const LIFECYCLE = [
  "received",
  "graded",
  "priced",
  "listed",
  "sold",
  "returned",
  "markdown",
];

export const ALLOWED = {
  received: ["graded"],
  graded: ["priced"],
  priced: ["listed"],
  listed: ["sold", "markdown", "returned"],
  markdown: ["listed", "sold", "returned"],
  sold: ["returned"],
  returned: [],
};

export const TERMINAL = ["returned"];

export function canTransition(from, to) {
  return (ALLOWED[from] ?? []).includes(to);
}

export function allowedFrom(from) {
  return ALLOWED[from] ?? [];
}