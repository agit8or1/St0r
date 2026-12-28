/**
 * Reads a UrBackup reply as JSON. JSON.parse and Response.json() quote the text they could not read in
 * their error, and callers log those errors, so a bad reply is reported by its HTTP status only: replies
 * can hold session ids, client names and settings.
 */
export function parseUrBackupReply(text: string, status: number): any {
  try {
    return JSON.parse(text);
  } catch {
    // Deliberately without the original error as `cause`: it contains part of the reply.
    throw new Error(`UrBackup sent a reply that is not valid JSON (HTTP ${status})`);
  }
}

export async function readUrBackupReply(response: Response): Promise<any> {
  return parseUrBackupReply(await response.text(), response.status);
}
