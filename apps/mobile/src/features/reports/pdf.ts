import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { formatMoney } from '@/lib/format';

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const money = (s: string | null | undefined) => esc(formatMoney(s));
export { esc };

export interface PdfSection {
  title: string;
  /** Rows of [label, value] pairs or full table rows. */
  table?: { head?: string[]; rows: string[][] };
  lines?: [string, string][];
  note?: string;
}

/** A simple Arabic RTL A4 document. All text is escaped. */
export function buildHtml(title: string, subtitle: string, sections: PdfSection[]): string {
  const body = sections
    .map((s) => {
      const lines = s.lines ? `<table class="kv">${s.lines.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(v)}</td></tr>`).join('')}</table>` : '';
      const table = s.table
        ? `<table class="grid">${s.table.head ? `<thead><tr>${s.table.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>${s.table.rows
            .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table>`
        : '';
      return `<section><h2>${esc(s.title)}</h2>${lines}${table}${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}</section>`;
    })
    .join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/>
<style>
  @page { size: A4; margin: 18mm 14mm; }
  body { font-family: -apple-system, "Segoe UI", Tahoma, "Noto Naskh Arabic", Arial, sans-serif; color: #101828; font-size: 12px; }
  header { border-bottom: 3px solid #0B7A64; padding-bottom: 8px; margin-bottom: 14px; }
  h1 { margin: 0; font-size: 20px; color: #075E4D; }
  .sub { color: #667085; margin-top: 4px; }
  h2 { font-size: 14px; margin: 18px 0 6px; color: #101828; }
  table { width: 100%; border-collapse: collapse; }
  .kv td { padding: 4px 0; border-bottom: 1px solid #EAECF0; }
  .kv td.num, .grid td { font-variant-numeric: tabular-nums; }
  .kv td.num { text-align: left; font-weight: 600; }
  .grid th { background: #E6F4F0; color: #075E4D; text-align: right; padding: 6px; font-size: 11px; }
  .grid td { padding: 6px; border-bottom: 1px solid #EAECF0; }
  .note { color: #667085; font-size: 11px; }
  footer { margin-top: 24px; color: #98A2B3; font-size: 10px; text-align: center; }
</style></head><body>
<header><h1>${esc(title)}</h1><div class="sub">${esc(subtitle)}</div></header>
${body}
<footer>اتولد من تطبيق حسابات العمارة</footer>
</body></html>`;
}

/** Native: create a PDF and open the share sheet. Web: open the browser print dialog (Save as PDF). */
export async function exportPdf(html: string, fileTitle: string): Promise<void> {
  if (Platform.OS === 'web') {
    await Print.printAsync({ html });
    return;
  }
  const { uri } = await Print.printToFileAsync({ html });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: fileTitle });
  } else {
    await Print.printAsync({ uri });
  }
}
