// Idempotent seed: 8 consignors, ~200 items, ledger events, split rules,
// plus the required edge cases (zero-sale consignor, disputed deduction,
// mid-quarter return). Deterministic RNG so repeated runs match.
// All amounts are INTEGER cents.

// Real titles/ISBNs (ISBN-13) grouped by category.
const POOL = [
  ["9780441013593", "Dune", "sci-fi"],
  ["9780441478125", "The Left Hand of Darkness", "sci-fi"],
  ["9780441569571", "Neuromancer", "sci-fi"],
  ["9780553380958", "Snow Crash", "sci-fi"],
  ["9780553380965", "The Diamond Age", "sci-fi"],
  ["9780812533552", "Ender's Game", "sci-fi"],
  ["9780553283686", "Hyperion", "sci-fi"],
  ["9780679728732", "Kindred", "fiction"],
  ["9780679732761", "Invisible Man", "fiction"],
  ["9780451526533", "1984", "fiction"],
  ["9780451526366", "Animal Farm", "fiction"],
  ["9781451673319", "Fahrenheit 451", "fiction"],
  ["9780060850524", "Brave New World", "fiction"],
  ["9780316769485", "The Catcher in the Rye", "fiction"],
  ["9780399501180", "Lord of the Flies", "fiction"],
  ["9781400033416", "Beloved", "fiction"],
  ["9780140444315", "Crime and Punishment", "fiction"],
  ["9780142437247", "Moby-Dick", "fiction"],
  ["9780684830407", "The Old Man and the Sea", "fiction"],
  ["9780141439556", "Pride and Prejudice", "classics"],
  ["9780141439686", "Sense and Sensibility", "classics"],
  ["9780141439587", "Emma", "classics"],
  ["9780141439662", "Persuasion", "classics"],
  ["9780141441147", "Jane Eyre", "classics"],
  ["9780141439563", "Wuthering Heights", "classics"],
  ["9780486284736", "Frankenstein", "classics"],
  ["9780141439570", "The Picture of Dorian Gray", "classics"],
  ["9780385199575", "Rebecca", "fiction"],
  ["9780140177398", "Of Mice and Men", "fiction"],
  ["9780060883287", "One Hundred Years of Solitude", "fiction"],
  ["9780385333849", "Slaughterhouse-Five", "fiction"],
  ["9781451624007", "Catch-22", "fiction"],
  ["9780684833392", "Cat's Cradle", "fiction"],
  ["9780553106633", "A Game of Thrones", "fiction"],
  ["9780553108033", "A Clash of Kings", "fiction"],
  ["9780547928227", "The Hobbit", "children"],
  ["9780590353403", "Harry Potter and the Sorcerer's Stone", "children"],
  ["9780064410786", "Charlotte's Web", "children"],
  ["9780394800011", "The Cat in the Hat", "children"],
  ["9780142410370", "Matilda", "children"],
  ["9780142410363", "The BFG", "children"],
  ["9780553266573", "The Diary of a Young Girl", "nonfiction"],
  ["9780618249657", "Silent Spring", "nonfiction"],
  ["9780743270755", "Team of Rivals", "nonfiction"],
  ["9780374275631", "Thinking, Fast and Slow", "nonfiction"],
  ["9780062320834", "Sapiens", "nonfiction"],
  ["9780307396297", "Quiet", "nonfiction"],
  ["9780553277999", "Night", "nonfiction"],
  ["9780394757544", "The Big Sleep", "mystery"],
  ["9780394710587", "The Maltese Falcon", "mystery"],
  ["9780307588364", "Gone Girl", "mystery"],
  ["9781594633669", "The Girl on the Train", "mystery"],
  ["9781250301697", "The Silent Patient", "mystery"],
  ["9780394732084", "Murder on the Orient Express", "mystery"],
  ["9780060940522", "Ariel", "poetry"],
  ["9780807083000", "Devotions", "poetry"],
  ["9780394720852", "Selected Poems of Elizabeth Bishop", "poetry"],
];

const CONSIGNORS = [
  ["Marisol Vega", 50, "marisol@vegabooks.example"],
  ["Hollis & Crane Books", 55, "orders@holliscrane.example"],
  ["Theo Okafor", 40, "theo.okafor@example.com"],
  ["Rivka Feld", 50, "r.feld@feldusedbooks.example"],
  ["Arthur Pendleton Estate", 45, "estate@pendleton.example"],
  ["Cormorant & Quill Used Books", 52, "buyer@cormorantquill.example"],
  ["Delphine Marchetti", 60, "delphine.marchetti@example.com"],
  ["Priya Raghunathan", 50, "priya.r@example.com"],
];

const CONDITIONS = ["Fine", "Very Good", "Good", "Fair"];
// Deterministic PRNG (mulberry32) so seeds are reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

export function seed(db) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM consignors").get().n;
  if (count > 0) return; // idempotent

  const rand = rng(20261231);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const intBetween = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

  const insConsignor = db.prepare(
    "INSERT INTO consignors (name, contact, base_pct, created_at) VALUES (?, ?, ?, ?)"
  );
  const insItem = db.prepare(
    `INSERT INTO items (consignor_id, isbn, title, category, condition, status,
                        asking_cents, sold_cents, received_at, sold_at, updated_at)
     VALUES (@consignorId, @isbn, @title, @category, @condition, @status,
             @askingCents, @soldCents, @receivedAt, @soldAt, @updatedAt)`
  );
  const insEvent = db.prepare(
    `INSERT INTO ledger_events (item_id, consignor_id, kind, amount_cents, occurred_at, note)
     VALUES (@itemId, @consignorId, @kind, @amountCents, @occurredAt, @note)`
  );
  const insRule = db.prepare(
    `INSERT INTO split_rules (consignor_id, category, base_pct, deduction_kind,
                              deduction_pct, deduction_cents, priority, created_at)
     VALUES (@consignorId, @category, @basePct, @deductionKind, @deductionPct,
             @deductionCents, @priority, @createdAt)`
  );

  const ids = new Map();
  const now = new Date().toISOString();

  db.transaction(() => {
    CONSIGNORS.forEach(([name, pct, contact], i) => {
      ids.set(i, insConsignor.run(name, contact, pct, daysAgo(150 - i * 12)).lastInsertRowid);
    });

    const addSale = (item, consignorId, soldCents, soldAt, note) => {
      insEvent.run({ itemId: item, consignorId, kind: "sale", amountCents: soldCents, occurredAt: soldAt, note: note ?? null });
    };
    const addReturn = (item, consignorId, soldCents, returnedAt) => {
      insEvent.run({ itemId: item, consignorId, kind: "return", amountCents: -soldCents, occurredAt: returnedAt, note: "returned to consignor" });
    };

    // --- Generated stock: 193 items across consignors 0..6 ---
    const statuses = ["sold", "sold", "sold", "on_shelf", "on_shelf", "markdown", "returned"];
    for (let i = 0; i < 193; i++) {
      const ci = i % 7; // spread across the first seven consignors
      const [isbn, title, category] = POOL[(i * 7 + ci) % POOL.length];
      const condition = CONDITIONS[i % CONDITIONS.length];
      const status = statuses[Math.floor(rand() * statuses.length)];
      const asking = intBetween(400, 1600);
      const received = intBetween(3, 120);
      const soldAgo = intBetween(1, Math.max(2, received - 1));
      const soldCents = status === "sold" || status === "returned"
        ? Math.round(asking * (0.75 + rand() * 0.2))
        : null;
      const itemId = insItem.run({
        consignorId: ids.get(ci), isbn, title, category, condition, status,
        askingCents: asking, soldCents,
        receivedAt: daysAgo(received),
        soldAt: status === "sold" || status === "returned" ? daysAgo(soldAgo) : null,
        updatedAt: now,
      }).lastInsertRowid;

      if (status === "sold") addSale(itemId, ids.get(ci), soldCents, daysAgo(soldAgo));
      if (status === "returned") {
        addSale(itemId, ids.get(ci), soldCents, daysAgo(soldAgo));
        addReturn(itemId, ids.get(ci), soldCents, daysAgo(Math.max(1, soldAgo - 6)));
      }
      if (status === "markdown") {
        const cut = Math.round(asking * 0.25);
        insEvent.run({ itemId, consignorId: ids.get(ci), kind: "markdown", amountCents: -cut, occurredAt: daysAgo(Math.max(1, received - 5)), note: "shelf markdown proposal accepted" });
      }
    }

    // --- Edge case 1: zero-sale consignor (Priya, index 7) — stock, no events ---
    for (const [isbn, title, category, condition, rec] of [
      ["9780307476432", "Outliers", "nonfiction", "Good", 96],
      ["9780307395863", "Into the Wild", "nonfiction", "Fine", 74],
      ["9780679720201", "The Stranger", "fiction", "Very Good", 51],
      ["9780143039563", "East of Eden", "fiction", "Good", 33],
      ["9780394720852", "Selected Poems of Elizabeth Bishop", "poetry", "Fine", 12],
    ]) {
      insItem.run({
        consignorId: ids.get(7), isbn, title, category, condition, status: "on_shelf",
        askingCents: intBetween(500, 1200), soldCents: null,
        receivedAt: daysAgo(rec), soldAt: null, updatedAt: now,
      });
    }

    // --- Edge case 2: disputed deduction (Hollis & Crane, index 1) ---
    const disputedAsking = 1500;
    const disputedItem = insItem.run({
      consignorId: ids.get(1), isbn: "9780062397348", title: "Guns, Germs, and Steel",
      category: "nonfiction", condition: "Good", status: "sold",
      askingCents: disputedAsking, soldCents: 1350,
      receivedAt: daysAgo(48), soldAt: daysAgo(11), updatedAt: now,
    }).lastInsertRowid;
    addSale(disputedItem, ids.get(1), 1350, daysAgo(11));
    insEvent.run({
      itemId: disputedItem, consignorId: ids.get(1), kind: "adjustment",
      amountCents: -1200, occurredAt: daysAgo(9),
      note: "damage deduction disputed by consignor — water staining, pending review",
    });

    // --- Edge case 3: mid-quarter return (Theo Okafor, index 2) ---
    const retItem = insItem.run({
      consignorId: ids.get(2), isbn: "9780062397355", title: "The Warmth of Other Suns",
      category: "nonfiction", condition: "Very Good", status: "returned",
      askingCents: 1400, soldCents: 1250,
      receivedAt: daysAgo(80), soldAt: daysAgo(21), updatedAt: now,
    }).lastInsertRowid;
    addSale(retItem, ids.get(2), 1250, daysAgo(21));
    addReturn(retItem, ids.get(2), 1250, daysAgo(6));

    // --- Split rules: base %, category overrides, typed deductions ---
    const rules = [
      [1, "children", 48, null, null, null, 0],
      [1, null, null, "damage", 5, null, 1],
      [2, null, null, null, null, 75, 0],          // flat handling deduction, cents
      [3, null, null, "returns", 3, null, 0],
      [4, "nonfiction", 42, null, null, null, 0],
      [5, "reference", 45, null, null, null, 0],
      [6, "poetry", 55, null, null, null, 0],
      [6, null, null, "damage", null, 150, 1],
      [0, null, null, "returns", 2, null, 0],
    ];
    for (const [ci, category, basePct, dedKind, dedPct, dedCents, priority] of rules) {
      insRule.run({
        consignorId: ids.get(ci), category, basePct, deductionKind: dedKind,
        deductionPct: dedPct, deductionCents: dedCents, priority, createdAt: now,
      });
    }
  })();
}