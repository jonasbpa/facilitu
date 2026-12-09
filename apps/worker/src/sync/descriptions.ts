import { isCardPaymentCorrection } from '@facilitu/domain';

import { MISSING_DESCRIPTION, type ProviderTransaction } from '../provider/connector.js';

type Descriptions = Pick<
  ProviderTransaction,
  'descriptionRaw' | 'descriptionClean' | 'descriptionIsFallback' | 'operationType'
>;

/**
 * The descriptions of a known transaction after a new read. The raw and the cleaned text are two
 * facts, each merged on its own: text the read carries replaces the stored one, an omitted one
 * stays, and the bill's vetoes read both. So a partial read never loses a refund.
 *
 * The one exception is a correction: when the read omits one text and the other explicitly says
 * payment (`isCardPaymentCorrection`), the omitted text describes what the bank corrected and is
 * dropped.
 */
export function mergeDescriptions(
  current: Descriptions,
  read: Descriptions,
): Omit<Descriptions, 'operationType'> {
  const rawOf = (row: Descriptions) =>
    row.descriptionIsFallback || row.descriptionRaw === MISSING_DESCRIPTION
      ? null
      : row.descriptionRaw;
  const readRaw = rawOf(read);
  const readClean = read.descriptionClean;
  const currentRaw = rawOf(current);
  const currentClean = current.descriptionClean;
  const corrects = (text: string | null, previousText: string | null) =>
    text !== null &&
    isCardPaymentCorrection({
      text,
      previousText,
      operationType: read.operationType,
      previousOperationType: current.operationType,
    });

  const raw = readRaw ?? (corrects(readClean, currentClean) ? null : currentRaw);
  const clean = readClean ?? (corrects(readRaw, currentRaw) ? null : currentClean);
  return {
    descriptionRaw: raw ?? clean ?? current.descriptionRaw,
    descriptionClean: clean,
    descriptionIsFallback: raw === null,
  };
}
