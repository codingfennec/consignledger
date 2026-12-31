// Intake CLI: add consignors and intaken items with idempotency keys.
//
//   node server/intake-cli.js consignor --name "Marisol Vega" --base-pct 50 [--contact email]
//   node server/intake-cli.js item --consignor "Marisol Vega" --isbn 9780441013593 \
//        --title "Dune" --category sci-fi --condition Fine --cents 1250 [--accession ACC-0012]
//
// Idempotency: consignor key = name (case-insensitive); item key =
// consignor + isbn + condition + accession. Re-submitting the same intake is
// rejected with a clear error (exit 1) and changes nothing — no double-credit.
// Prices are INTEGER cents only (--cents); no floating-point money anywhere.
import { openDb } from "./db.js";
import { addConsignor, addIntakeItem, IntakeError, DuplicateIntakeError } from "./intake.js";

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new IntakeError(`unexpected argument "${a}"`);
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

const USAGE = `Usage:
  node server/intake-cli.js consignor --name NAME --base-pct PCT [--contact EMAIL] [--actor WHO]
  node server/intake-cli.js item --consignor NAME --isbn ISBN13 --title TITLE --category CAT
        --condition Fine|Very Good|Good|Fair --cents INTEGER [--accession ACC] [--actor WHO]

Money is integer cents only. Re-running the same intake is a no-op
(duplicate key rejected with exit code 1; nothing is credited twice).`;

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") {
    console.log(USAGE);
    process.exit(command ? 0 : 2);
  }
  const flags = parseArgs(rest);
  const actor = String(flags.actor || "cli");
  const asJson = Boolean(flags.json);
  const db = openDb(process.env.DB_PATH);

  try {
    if (command === "consignor") {
      const out = addConsignor(db, {
        name: flags.name,
        contact: typeof flags.contact === "string" ? flags.contact : null,
        basePct: Number(flags["base-pct"]),
        actor,
      });
      console.log(asJson ? JSON.stringify(out) : `consignor created: ${out.name} (id ${out.consignorId}, base ${out.basePct}%)`);
    } else if (command === "item") {
      const out = addIntakeItem(db, {
        consignor: flags.consignor,
        isbn: flags.isbn,
        title: flags.title,
        category: flags.category,
        condition: flags.condition,
        askingCents: Number(flags.cents),
        accession: typeof flags.accession === "string" ? flags.accession : "",
        actor,
      });
      console.log(asJson
        ? JSON.stringify(out)
        : `item intaken: ${out.isbn} ${out.condition} asking ${out.askingCents}c (item id ${out.itemId})`);
    } else {
      console.error(`unknown command "${command}"\n\n${USAGE}`);
      process.exit(2);
    }
    db.close();
    process.exit(0);
  } catch (err) {
    db.close();
    if (err instanceof DuplicateIntakeError) {
      console.error(`duplicate rejected: ${err.message}`);
      process.exit(1);
    }
    if (err instanceof IntakeError) {
      console.error(`error: ${err.message}\n\n${USAGE}`);
      process.exit(2);
    }
    console.error(`error: ${err.message}`);
    process.exit(2);
  }
}

main();