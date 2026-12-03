import type { PiiRedactionCounts, PiiRedactionResult } from '../types/business';

const EMAIL_REGEX =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// SSN: 123-45-6789 or 123 45 6789 (explicitly avoid matching 9-digit revenue numbers)
const SSN_REGEX =
  /\b(?:ssn[\s:#-]*)?(\d{3}[-\s]\d{2}[-\s]\d{4})\b/gi;

// EIN: 12-3456789 (standard IRS Employer Identification Number format XX-XXXXXXX)
const EIN_REGEX =
  /\b(?:(?:ein|fein|tax\s*id)[\s:#-]*)?(\d{2}-\d{7})\b/gi;

// US & international phone numbers: (202) 555-0192, 202-555-0192, +1 202.555.0192
const PHONE_REGEX =
  /(?:(?:\+?1[\s.-]?)?\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}|\+?1[\s.-]\d{3}[\s.-]\d{3}[\s.-]\d{4}|\b\d{3}[-.]\d{3}[-.]\d{4}\b)/g;

export function scrubPii(rawText: string): PiiRedactionResult {
  const counts: PiiRedactionCounts = {
    emails: 0,
    phones: 0,
    ssns: 0,
    eins: 0,
  };

  let sanitized = rawText;

  sanitized = sanitized.replace(EMAIL_REGEX, () => {
    counts.emails += 1;
    return '[REDACTED_EMAIL]';
  });

  sanitized = sanitized.replace(SSN_REGEX, () => {
    counts.ssns += 1;
    return '[REDACTED_SSN]';
  });

  sanitized = sanitized.replace(EIN_REGEX, () => {
    counts.eins += 1;
    return '[REDACTED_EIN]';
  });

  sanitized = sanitized.replace(PHONE_REGEX, () => {
    counts.phones += 1;
    return '[REDACTED_PHONE]';
  });

  const totalRedacted =
    counts.emails + counts.phones + counts.ssns + counts.eins;

  return {
    sanitizedText: sanitized,
    counts,
    totalRedacted,
  };
}

export function formatRedactionNotice(counts: PiiRedactionCounts): string {
  const parts: string[] = [];
  if (counts.emails > 0) {
    parts.push(`${counts.emails} email${counts.emails > 1 ? 's' : ''}`);
  }
  if (counts.phones > 0) {
    parts.push(`${counts.phones} phone number${counts.phones > 1 ? 's' : ''}`);
  }
  if (counts.ssns > 0) {
    parts.push(`${counts.ssns} SSN${counts.ssns > 1 ? 's' : ''}`);
  }
  if (counts.eins > 0) {
    parts.push(`${counts.eins} EIN${counts.eins > 1 ? 's' : ''}`);
  }
  if (parts.length === 0) return '';
  return `Automatically stripped ${parts.join(', ')} before sending to AI analysis.`;
}
