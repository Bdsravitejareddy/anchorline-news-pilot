import { NextResponse } from "next/server";
import { getTrades, type Trade } from "@/lib/metrics";
import { alpaca, type Position } from "@/lib/alpaca";
import { explainShareImpact } from "@/lib/email/plain-impact";

export const dynamic = "force-dynamic";

type ExportRow = {
  id: number;
  symbol: string;
  statusLabel: string;
  rawStatus: string;
  qty: number;
  entryPrice: number | null;
  currentOrExitPrice: number | null;
  costBasis: number | null;
  pnl: number | null;
  returnPct: number | null;
  spyReturnPct: number | null;
  alphaPct: number | null;
  stopPrice: number | null;
  takeProfitPrice: number | null;
  entryAt: string;
  exitAt: string;
  deadline: string;
  exitReason: string;
  source: string;
  catalyst: string;
  shareImpact: string;
};

const HEADERS = [
  "Trade ID",
  "Symbol",
  "Status",
  "Qty",
  "Entry Price ($)",
  "Current / Exit Price ($)",
  "Cost Basis ($)",
  "P&L ($)",
  "Return (%)",
  "SPY Return (%)",
  "Alpha vs SPY (%)",
  "Stop Price ($)",
  "Take-Profit Price ($)",
  "Entry Time (UTC)",
  "Exit Time (UTC)",
  "Sell-By Deadline",
  "Exit Reason",
  "News Source",
  "Catalyst",
  "What It Means For The Share",
];

function statusLabel(s: string): string {
  if (s === "open") return "Held";
  if (s === "closed") return "Sold";
  if (s === "pending") return "Queued";
  if (s === "cancelled" || s === "canceled") return "Cancelled";
  return s;
}

function toExportRow(t: Trade, posBySym: Map<string, Position>): ExportRow {
  const p = t.status === "open" ? posBySym.get(t.symbol) : undefined;
  const entry = p && Number.isFinite(Number(p.avg_entry_price)) ? Number(p.avg_entry_price) : t.entry_price;
  const currentOrExit =
    t.status === "closed"
      ? t.exit_price
      : p && Number.isFinite(Number(p.current_price))
        ? Number(p.current_price)
        : null;
  const costBasis = entry !== null ? Math.round(Math.abs(entry * t.qty) * 100) / 100 : null;
  const pnl =
    t.status === "closed"
      ? t.pnl
      : p && Number.isFinite(Number(p.unrealized_pl))
        ? Math.round(Number(p.unrealized_pl) * 100) / 100
        : null;
  const returnPct =
    t.status === "closed"
      ? t.return_pct
      : p && Number.isFinite(Number(p.unrealized_plpc))
        ? Math.round(Number(p.unrealized_plpc) * 10000) / 100
        : null;

  return {
    id: t.id,
    symbol: t.symbol,
    statusLabel: statusLabel(t.status),
    rawStatus: t.status,
    qty: t.qty,
    entryPrice: entry,
    currentOrExitPrice: currentOrExit,
    costBasis,
    pnl,
    returnPct,
    spyReturnPct: t.spy_return_pct,
    alphaPct: t.alpha_pct,
    stopPrice: t.stop_price,
    takeProfitPrice: t.take_profit_price,
    entryAt: t.entry_at ?? "",
    exitAt: t.exit_at ?? "",
    deadline: t.deadline_date ?? "",
    exitReason: t.exit_reason ?? "",
    source: t.source_key ?? "",
    catalyst: t.catalyst ?? "",
    shareImpact: explainShareImpact(t.catalyst ?? ""),
  };
}

function rowValues(r: ExportRow): (string | number | null)[] {
  return [
    r.id,
    r.symbol,
    r.statusLabel,
    r.qty,
    r.entryPrice,
    r.currentOrExitPrice,
    r.costBasis,
    r.pnl,
    r.returnPct,
    r.spyReturnPct,
    r.alphaPct,
    r.stopPrice,
    r.takeProfitPrice,
    r.entryAt,
    r.exitAt,
    r.deadline,
    r.exitReason,
    r.source,
    r.catalyst,
    r.shareImpact,
  ];
}

function csvCell(v: string | number | null): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv(rows: ExportRow[]): string {
  const lines = [HEADERS.map(csvCell).join(",")];
  for (const r of rows) {
    lines.push(rowValues(r).map(csvCell).join(","));
  }
  // UTF-8 BOM ensures Excel parses Unicode minus/currency characters cleanly.
  return "\uFEFF" + lines.join("\r\n");
}

function xmlEsc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildWorksheet(name: string, rows: ExportRow[]): string {
  const headerCells = HEADERS.map(
    h => `<Cell ss:StyleID="hdr"><Data ss:Type="String">${xmlEsc(h)}</Data></Cell>`,
  ).join("");
  const dataRows = rows
    .map(r => {
      const cells = rowValues(r)
        .map(v => {
          if (v === null || v === undefined || v === "") return `<Cell><Data ss:Type="String"></Data></Cell>`;
          if (typeof v === "number" && Number.isFinite(v)) {
            return `<Cell><Data ss:Type="Number">${v}</Data></Cell>`;
          }
          return `<Cell><Data ss:Type="String">${xmlEsc(String(v))}</Data></Cell>`;
        })
        .join("");
      return `<Row>${cells}</Row>`;
    })
    .join("\n");

  return `<Worksheet ss:Name="${xmlEsc(name)}">
  <Table>
    <Row>${headerCells}</Row>
    ${dataRows}
  </Table>
</Worksheet>`;
}

function buildExcelXml(allRows: ExportRow[]): string {
  const heldAndQueued = allRows.filter(r => r.rawStatus === "open" || r.rawStatus === "pending");
  const sold = allRows.filter(r => r.rawStatus === "closed");

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Font ss:FontName="Arial" ss:Size="10"/>
    </Style>
    <Style ss:ID="hdr">
      <Font ss:FontName="Arial" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#111111" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  ${buildWorksheet("All Trades", allRows)}
  ${buildWorksheet("Held & Queued", heldAndQueued)}
  ${buildWorksheet("Sold", sold)}
</Workbook>`;
}

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const format = (searchParams.get("format") || "csv").toLowerCase();
    const status = (searchParams.get("status") || "all").toLowerCase();
    const qSym = (searchParams.get("q") || "").trim().toUpperCase();

    const [trades, positions] = await Promise.all([
      getTrades(1000),
      alpaca.positions().catch(() => [] as Position[]),
    ]);

    const posBySym = new Map(positions.map(p => [p.symbol, p]));
    let rows = trades.map(t => toExportRow(t, posBySym));

    if (status === "open" || status === "closed" || status === "pending") {
      rows = rows.filter(r => r.rawStatus === status);
    }
    if (qSym) {
      rows = rows.filter(r => r.symbol.toUpperCase().includes(qSym));
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const suffix = status !== "all" ? `-${status}` : "";

    if (format === "excel" || format === "xls" || format === "xlsx") {
      const xml = buildExcelXml(rows);
      return new NextResponse(xml, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.ms-excel; charset=utf-8",
          "Content-Disposition": `attachment; filename="anchorline-trades${suffix}-${stamp}.xls"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const csv = buildCsv(rows);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="anchorline-trades${suffix}-${stamp}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Export failed" },
      { status: 500 },
    );
  }
}
