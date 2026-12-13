import winston from 'winston';
import { redactSecrets } from './redact.js';

const { combine, timestamp, printf, colorize, errors } = winston.format;

// Line breaks in a message become visible \n / \r: values from requests, endpoints or UrBackup that are
// interpolated into a message cannot start a forged log line. (Stack traces keep theirs.)
export const oneLine = (text: string) => text.replace(/\r/g, '\\r').replace(/\n/g, '\\n');

// Session ids, salts, password hashes and auth keys never reach the log (see redact.ts).
const redact = winston.format((info) => {
  if (typeof info.message === 'string') info.message = oneLine(redactSecrets(info.message));
  if (typeof info.stack === 'string') info.stack = redactSecrets(info.stack);
  return info;
});

const logFormat = printf(({ level, message, timestamp, stack }) => {
  return `${timestamp} [${level}]: ${stack || message}`;
});

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: combine(
    errors({ stack: true }),
    redact(),
    timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    logFormat
  ),
  transports: [
    new winston.transports.Console({
      format: combine(
        colorize(),
        timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        logFormat
      ),
    }),
  ],
});
