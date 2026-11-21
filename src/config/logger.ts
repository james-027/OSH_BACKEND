import { createLogger, format, transports } from "winston";

const { combine, timestamp, printf, colorize, align } = format;

const instanceSuffix = process.env.NODE_APP_INSTANCE
  ? `.${process.env.NODE_APP_INSTANCE}`
  : "";

const logger = createLogger({
  level: process.env.NODE_ENV === "production" ? "info" : "debug",
  format: combine(
    colorize({ all: true }), // Enable colors for console output
    timestamp({
      format: "YYYY-MM-DD HH:mm:ss",
    }),
    align(),
    printf((info) => `[${info.timestamp}] ${info.level}: ${info.message}`)
  ),
  transports: [
    new transports.Console(), // Log to console
    // File transports for production logging (partitioned per PM2 instance to avoid Windows EBUSY locking)
    new transports.File({
      filename: `logs/error${instanceSuffix}.log`,
      level: "error",
      maxsize: 5242880, // 5MB
      maxFiles: 5,
      tailable: true,
    }),
    new transports.File({
      filename: `logs/combined${instanceSuffix}.log`,
      maxsize: 5242880, // 5MB
      maxFiles: 5,
      tailable: true,
    }),
  ],
  exceptionHandlers: [
    new transports.Console(),
    new transports.File({
      filename: `logs/exceptions${instanceSuffix}.log`,
      maxsize: 5242880, // 5MB
      maxFiles: 3,
      tailable: true,
    }),
  ],
  rejectionHandlers: [
    new transports.Console(),
    new transports.File({
      filename: `logs/rejections${instanceSuffix}.log`,
      maxsize: 5242880, // 5MB
      maxFiles: 3,
      tailable: true,
    }),
  ],
});

export default logger;
