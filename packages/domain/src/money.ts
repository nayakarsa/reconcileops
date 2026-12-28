/**
 * Exact fixed-point IDR money utilities using BigInt.
 * Binary floating-point JS Number is strictly forbidden for monetary calculations.
 */

export type IdrAmount = bigint;
export type IdrString = string;

const INTEGER_REGEX = /^-?\d+$/;

export function parseIdr(input: string | bigint): IdrAmount {
  if (typeof input === "bigint") {
    return input;
  }
  const trimmed = input.trim();
  if (!INTEGER_REGEX.test(trimmed)) {
    throw new Error(`Invalid exact integer IDR amount: "${input}"`);
  }
  return BigInt(trimmed);
}

export function parsePositiveIdr(input: string | bigint): IdrAmount {
  const val = parseIdr(input);
  if (val <= 0n) {
    throw new Error(`IDR amount must be positive, got: ${val.toString()}`);
  }
  return val;
}

export function toIdrString(amount: IdrAmount): IdrString {
  return amount.toString();
}

export function formatIdrDisplay(amount: IdrAmount | IdrString): string {
  const val = typeof amount === "bigint" ? amount : parseIdr(amount);
  const negative = val < 0n;
  const abs = negative ? -val : val;
  const digits = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}Rp${digits}`;
}

export function sumIdr(amounts: readonly IdrAmount[]): IdrAmount {
  let total = 0n;
  for (const a of amounts) {
    total += a;
  }
  return total;
}

export function absIdr(amount: IdrAmount): IdrAmount {
  return amount < 0n ? -amount : amount;
}

/**
 * Exact integer percentage check (e.g., PPh 23 = 2% of base amount).
 * Returns true only if delta * 100n === baseAmount * BigInt(percent) with zero remainder.
 */
export function isExactPercentOf(
  delta: IdrAmount,
  baseAmount: IdrAmount,
  percent: number
): boolean {
  if (delta <= 0n || baseAmount <= 0n) return false;
  return delta * 100n === baseAmount * BigInt(percent);
}
