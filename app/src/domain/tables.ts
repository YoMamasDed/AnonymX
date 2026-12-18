/** Nomi delle tabelle e formato degli id di riga condivisi tra motore e servizi. */

export const msgTable = (contactId: string): string => `m:${contactId}`;
export const groupMsgTable = (groupId: string): string => `gm:${groupId}`;
export const pad10 = (n: number): string => String(n).padStart(10, '0');
