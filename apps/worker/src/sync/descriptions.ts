import { hasCardPaymentWording, isCardPaymentCorrection } from '@facilitu/domain';

import { MISSING_DESCRIPTION, type ProviderTransaction } from '../provider/connector.js';

type Descriptions = Pick<
  ProviderTransaction,
  'descriptionRaw' | 'descriptionClean' | 'operationType'
> & {
  /** Null on a stored row: not known whether `descriptionRaw` is the bank's raw text. */
  descriptionIsFallback: boolean | null;
};

/**
 * The descriptions of a known transaction after a new read. The raw and the cleaned text are two
 * facts, each merged on its own: text the read carries replaces the stored one, an omitted one
 * stays, and the bill's vetoes read both. So a partial read never loses a refund.
 *
 * The one exception is a correction: when the read omits one text and the other explicitly says
 * payment (`isCardPaymentCorrection`), the omitted text describes what the bank corrected and is
 * dropped.
 *
 * A row stored before the cleaned text was kept apart may hold that cleaned text as if it were
 * raw (`descriptionIsFallback` null). A read with only a cleaned text replaces it, as long as the
 * stored text has no wording the payment and refund checks read: generic text is no evidence.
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
  const unknownRaw = current.descriptionIsFallback === null;
  const outdated =
    unknownRaw &&
    readRaw === null &&
    readClean !== null &&
    !hasCardPaymentWording(current.descriptionRaw);
  const currentRaw = outdated ? null : rawOf(current);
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
    // Still unknown while no read has said which text the row holds.
    descriptionIsFallback: raw === null ? true : readRaw === null && unknownRaw ? null : false,
  };
}
