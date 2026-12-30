# Test your recovery safely

This exercise shows whether you can get data back. It uses one harmless file and does not touch real data.

## What counts as proof

| What you see | What it shows |
|---|---|
| A backup finished | UrBackup stored files. Not that they can be read back |
| Replication succeeded | The transfer ended without an error. Not that the copy can be restored |
| "Restore initiated successfully" | UrBackup accepted the request. Not that a file arrived |
| A file drill passed | One known file came back from the standby server with the right content |
| A boot drill passed | One image started and its service answered |
| You restored and opened the file yourself | That file, on that day |

## Restore one file by hand

1. On a test endpoint, make a folder `st0r-recovery-test` inside a folder that is backed up. Put a text file in it with
   today's date.
2. Write down its checksum: `Get-FileHash FILE` on Windows, `sha256sum FILE` on Linux.
3. Start a file backup in St0r and wait until it is finished.
4. Rename the original file.
5. In St0r, open the endpoint, choose the newest backup, select only that file and restore it.
6. Look on the endpoint: the file is back. Compare its checksum with the one you wrote down.
7. Note the date, the backup used, how long it took and the result. Delete the test folder.

St0r restores only to the original place. Never select a real folder for this exercise.

## Restore without the backup server

At least once a year, assume that the backup server is gone:

1. Use a separate test machine on a network without a route to production.
2. Install St0r and UrBackup from a [verified release](release-verification.md), using only the second copy and the
   keys you stored elsewhere. Take a copy of the second copy; do not work on it directly.
3. Restore one file and, if you use image backups, start one image without a network connection.
4. Write down everything that was missing. That list is the real result.
5. Erase the test machine: it now holds real backups.

## Let St0r repeat it

[Recovery drills](../recovery-verification.md) restore a known file from the standby server on a schedule and compare
it with a checksum kept in St0r. They work in their own folder and delete only what they made.
