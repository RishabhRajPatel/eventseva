// Saving a CSV as a file, rather than pasting it into a message.
//
// The export used to go out as `Share.share({ message: csv })` — the whole spreadsheet as the *body
// of a message*. For a handful of rows that works by accident; for a year of a tent house's
// transactions it is thousands of lines of text handed to WhatsApp, which truncates it, or to a
// mail app, which sends it as an unreadable wall. Phase F recorded it as "the CSV goes through the
// OS share sheet rather than to storage, because the app asks for no file permission".
//
// It needs no permission. The cache directory is the app's own private storage — Android has never
// required a permission to write there, and `MANAGE_EXTERNAL_STORAGE` would be a wildly
// disproportionate thing to ask for in exchange for saving a spreadsheet. The file is written
// there, handed to the share sheet as a file, and the OS takes it from there: Drive, mail, a
// messaging app, or Files.
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Share } from 'react-native';

/** Excel on Windows reads a CSV as the system codepage unless a BOM says otherwise. */
const BOM = '﻿';

/** `transactions-2026-11-01-to-2026-11-30.csv` — the window is in the name, not only in the rows. */
export const csvFileName = (what: string, from: string, to: string) => `${what}-${from}-to-${to}.csv`;

/**
 * Writes the CSV and opens the share sheet on the file.
 *
 * Falls back to sharing the text when the platform has no share-a-file capability — a web build,
 * or a device whose share sheet cannot take a file. That is the old behaviour, kept as the floor
 * rather than as the plan, so the button never simply fails.
 */
export async function shareCsv(csv: string, fileName: string, title: string): Promise<'file' | 'text'> {
  if (await Sharing.isAvailableAsync()) {
    const file = new File(Paths.cache, fileName);
    // Overwrite: the name carries the window, so exporting the same window twice is the same file
    // and leaving the first one behind would only fill the cache.
    file.create({ overwrite: true });
    file.write(BOM + csv);
    await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: title, UTI: 'public.comma-separated-values-text' });
    return 'file';
  }
  await Share.share({ message: csv, title });
  return 'text';
}
