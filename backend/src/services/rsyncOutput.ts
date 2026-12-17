/**
 * Reads rsync's stdout for `--info=progress2 --stats`.
 *
 * Output arrives in arbitrary chunks: a progress line can be split across two chunks, and one chunk can
 * hold many lines (progress2 ends each update with \r). Lines are therefore buffered and parsed whole,
 * and every one of them counts, not only the first in a chunk. The byte count reported at the end comes
 * from rsync's own `Total bytes sent:` summary; the progress figures are only the fallback.
 */
export class RsyncOutput {
  /** Highest byte count seen in a progress line. */
  progressBytes = 0;
  /** Last percentage seen in a progress line, or null before the first one. */
  percent: number | null = null;
  /** `Total bytes sent:` from the --stats summary, or null if it has not appeared. */
  totalSent: number | null = null;
  private carry = '';

  /** Feeds one chunk of stdout; returns true if it contained at least one progress update. */
  push(text: string): boolean {
    const lines = (this.carry + text).split(/[\r\n]/);
    this.carry = lines.pop() ?? '';
    // A partial line never grows without bound, whatever rsync prints.
    if (this.carry.length > 4096) this.carry = this.carry.slice(-4096);
    let progressed = false;
    for (const line of lines) progressed = this.line(line) || progressed;
    return progressed;
  }

  /** Parses whatever is left once the stream has ended. */
  end(): void {
    if (this.carry) this.line(this.carry);
    this.carry = '';
  }

  /** The bytes this rsync run sent: the --stats total when rsync printed it, else the last progress figure. */
  get bytesSent(): number {
    return this.totalSent ?? this.progressBytes;
  }

  private line(line: string): boolean {
    const progress = line.match(/^\s*(\d[\d,]*)\s+(\d{1,3})%/);
    if (progress) {
      this.progressBytes = Math.max(this.progressBytes, Number(progress[1].replace(/,/g, '')));
      this.percent = Number(progress[2]);
      return true;
    }
    const total = line.match(/^Total bytes sent:\s*([\d,.]+)/);
    if (total) this.totalSent = Number(total[1].replace(/[,.]/g, ''));
    return false;
  }
}
