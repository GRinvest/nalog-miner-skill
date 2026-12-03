/**
 * Local tariff math for `--dry-run` previews. The server is authoritative:
 * this module never writes and never talks to the network. It exists so an agent
 * can show the same tier breakdown without a request; a mismatch with the server
 * result is reported as a warning after a real save.
 */

export type GridStep = { fromKwh: string; toKwh: string | null; price: string };
export type TariffGrid = { validFrom: string; steps: GridStep[] };

export type Band = {
  fromKwh: string;
  toKwh: string | null;
  price: string;
  kwh: string;
  costRub: string;
};

export type PowerPreview = {
  available: true;
  source: "local-cache";
  tariffValidFrom: string | null;
  totalKwh: string;
  costRub: string;
  byStep: Band[];
  note?: string;
};

/**
 * Порядок ступеней как его задал человек — до сортировки. Проверять надо именно
 * исходный массив: bands() сортирует по потолкам, и убывание с null не последним
 * иначе проходят молча. Возвращает проблемы (exit 6 у CLI) и предупреждения.
 */
export type TariffCheck = { problems: string[]; warnings: string[] };

export function checkTariffOrder(steps: GridStep[], validFrom: string): TariffCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  let prevTo: number | null = null;
  let nullSeen = false;
  steps.forEach((step, index) => {
    if (Number(step.price) < 0) problems.push(`tariff grid from ${validFrom}: price must not be negative`);
    if (nullSeen) problems.push(`tariff grid from ${validFrom}: step ${index + 1} comes after the open-ended step — the step without a ceiling must be last`);
    if (step.toKwh == null || step.toKwh === "") {
      nullSeen = true;
      if (index !== steps.length - 1) problems.push(`tariff grid from ${validFrom}: the open-ended step (no toKwh) must be the last one, but step ${index + 1} comes after it`);
      return;
    }
    const to = Number(step.toKwh);
    if (prevTo != null && to <= prevTo) {
      problems.push(`tariff grid from ${validFrom}: ceilings must strictly increase: step ${index + 1} ceiling ${step.toKwh} is not greater than previous ${prevTo}`);
    }
    prevTo = to;
  });
  const last = steps[steps.length - 1];
  if (last && last.toKwh != null && last.toKwh !== "") {
    warnings.push(`tariff grid from ${validFrom}: no open tail — volume above ${last.toKwh} kWh is priced at the last step price ${last.price}`);
  }
  return { problems, warnings };
}

export function monthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** The grid effective for a month: the latest validFrom not after the month end. */
export function pickGrid(grids: TariffGrid[], year: number, month: number): TariffGrid | null {
  const end = monthEnd(year, month);
  const applicable = grids
    .filter((grid) => grid.validFrom <= end)
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  return applicable.length ? (applicable[applicable.length - 1] ?? null) : null;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Split consumption across tiers and price each slice. */
export function bands(totalKwh: number, steps: GridStep[]): Band[] {
  const sorted = [...steps].sort((a, b) => Number(a.fromKwh) - Number(b.fromKwh));
  let prev = 0;
  const out: Band[] = [];
  for (const step of sorted) {
    const cap = step.toKwh == null || step.toKwh === "" ? null : Number(step.toKwh);
    const upper = cap ?? totalKwh;
    const kwh = Math.max(0, Math.min(totalKwh, upper) - prev);
    out.push({
      fromKwh: step.fromKwh,
      toKwh: step.toKwh,
      price: step.price,
      kwh: round(kwh, 3).toFixed(3),
      costRub: round(kwh * Number(step.price), 2).toFixed(2),
    });
    if (cap == null) break;
    prev = cap;
    if (prev >= totalKwh) break;
  }
  return out;
}

export function previewPower(
  grids: TariffGrid[],
  body: { year: number; month: number; meterStart?: string | number; meterEnd?: string | number },
): PowerPreview | null {
  if (body.year == null || body.month == null) return null;
  const total = Math.max(0, Number(body.meterEnd ?? 0) - Number(body.meterStart ?? 0));
  const grid = pickGrid(grids, body.year, body.month);
  if (!grid) {
    return {
      available: true,
      source: "local-cache",
      tariffValidFrom: null,
      totalKwh: round(total, 3).toFixed(3),
      costRub: "0.00",
      byStep: [],
      note: "no tariff grid for this month — cost is 0 until you add a grid",
    };
  }
  const list = bands(total, grid.steps);
  const cost = list.reduce((sum, band) => sum + Number(band.costRub), 0);
  return {
    available: true,
    source: "local-cache",
    tariffValidFrom: grid.validFrom,
    totalKwh: round(total, 3).toFixed(3),
    costRub: cost.toFixed(2),
    byStep: list,
  };
}
