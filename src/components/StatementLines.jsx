import { formatCents } from "../lib/money.js";

const KIND_LABEL = { sale: "Sale", return: "Return", adjustment: "Adjustment" };

// Line-level reconciliation: one ruled row per ledger event — gross amount,
// consignor share after the effective split, typed deductions, and net. The
// footed total row proves payout === Σ net === share − deductions (integer cents).
export default function StatementLines({ statement }) {
  const t = statement.totals;
  if (!statement.lines.length) {
    return (
      <div className="empty-state">
        <p className="empty-title">No movements this period</p>
        <p>This consignor had no sales, returns, or adjustments in the window — payout is zero.</p>
      </div>
    );
  }
  return (
    <table className="ledger stmt-table">
      <thead>
        <tr>
          <th scope="col">Kind</th>
          <th scope="col">Item</th>
          <th scope="col" className="num">Amount</th>
          <th scope="col" className="num col-share" title="Consignor share after the effective split">Share</th>
          <th scope="col" className="num col-ded" title="Typed deductions applied to the share">Deductions</th>
          <th scope="col" className="num" title="Net = share − deductions, rounded per line">Net</th>
        </tr>
      </thead>
      <tbody>
        {statement.lines.map((l) => (
          <tr key={`${statement.consignor.id}-${l.eventId}`}>
            <td><span className={`badge badge-${l.kind}`}>{KIND_LABEL[l.kind]}</span></td>
            <td className="cell-title"><span className="title-sub">{l.label}</span></td>
            <td className="num">{formatCents(l.amountCents)}</td>
            <td className="num col-share">{formatCents(l.shareCents)}</td>
            <td className="num col-ded">{formatCents(l.deductionCents)}</td>
            <td className="num">{formatCents(l.netCents)}</td>
          </tr>
        ))}
        <tr className="stmt-total">
          <td colSpan={2} title={`Gross ${formatCents(t.grossCents)} · returns reversed ${formatCents(t.returnsCents)}`}>
            Footed total · {t.lineCount} lines
          </td>
          <td className="num">{formatCents(t.grossCents)}</td>
          <td className="num col-share">{formatCents(t.shareCents)}</td>
          <td className="num col-ded">{formatCents(t.deductionsCents)}</td>
          <td className="num">{formatCents(t.payoutCents)}</td>
        </tr>
      </tbody>
    </table>
  );
}