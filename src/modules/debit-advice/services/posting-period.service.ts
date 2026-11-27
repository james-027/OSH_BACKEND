import { Injectable, HttpException, HttpStatus } from "@nestjs/common";
import { getCtgiBosDwhConnection } from "../../../utils/dwh-datasources";
import logger from "src/config/logger";

export interface PostingPeriodRow {
  PERIODNAME: string;
  STATUS: string;
  ISLOCKED: number;
}

export interface PostingPeriodCheckResult {
  isValid: boolean;
  periodName: string | null;
  status: string | null;
  isLocked: number | null;
  errorMessage: string | null;
}

export interface RestrictedPostingPeriod {
  periodName: string;
  docDateFrom: string;
  docDateTo: string;
  status: string;
  isLocked: number;
}

@Injectable()
export class PostingPeriodService {
  /**
   * Checks whether a given document date falls within a closed or locked posting period.
   * Any period ending before the 1st of the current month is treated as closed ('C').
   */
  async checkPostingPeriod(
    docDate: string,
    company = "CTGI",
    branch = "HO",
  ): Promise<PostingPeriodCheckResult> {
    if (!docDate) {
      throw new HttpException(
        "docDate is required",
        HttpStatus.BAD_REQUEST,
      );
    }

    const bosSourceConn = await getCtgiBosDwhConnection();

    try {
      const query = `
        SELECT
          a.PERIODNAME,
          CASE
            WHEN a.docdateto < DATE_FORMAT(CURDATE(), '%Y-%m-01') THEN 'C'
            ELSE IFNULL(b.STATUS, 'O')
          END AS STATUS,
          IFNULL(b.ISLOCKED, 0) AS ISLOCKED
        FROM postingperiods a
        LEFT JOIN postingperiodstatus b
          ON b.company = ?
          AND b.branch = ?
          AND b.periodcode = a.periodcode
        WHERE ? >= a.docdatefrom
          AND ? <= a.docdateto
        LIMIT 1
      `;

      const [rows] = (await bosSourceConn.execute(query, [
        company,
        branch,
        docDate,
        docDate,
      ])) as [PostingPeriodRow[], any];

      if (!rows || rows.length === 0) {
        return {
          isValid: true,
          periodName: null,
          status: null,
          isLocked: null,
          errorMessage: null,
        };
      }

      const row = rows[0];
      const isLocked = Number(row.ISLOCKED);
      const status = row.STATUS;
      let errorMessage: string | null = null;

      if (isLocked === 1) {
        errorMessage = `Posting Date [${docDate}] was already locked!`;
      } else if (isLocked === 0 && status === "C") {
        errorMessage = `Posting Date [${docDate}] was already closed!`;
      }

      return {
        isValid: errorMessage === null,
        periodName: row.PERIODNAME,
        status,
        isLocked,
        errorMessage,
      };
    } catch (error: any) {
      logger.error(
        `[POSTING-PERIOD] Failed to check posting period for date ${docDate}: ${error.message}`,
      );
      throw new HttpException(
        `Failed to check posting period: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    } finally {
      try {
        await bosSourceConn.release();
      } catch (err) {
        console.error("Error releasing bosSourceConn:", err);
      }
    }
  }

  /**
   * Returns all closed or locked posting periods (including any period ending before
   * the current month) so the frontend datepicker can disable only those periods.
   */
async getRestrictedPostingPeriods(
    year?: number,
    company = "CTGI",
    branch = "HO",
  ): Promise<RestrictedPostingPeriod[]> {
    const bosSourceConn = await getCtgiBosDwhConnection();
    const targetYear =
      year && !Number.isNaN(year) ? year : new Date().getFullYear();

    try {
      const query = `
        SELECT
          a.PERIODNAME,
          DATE_FORMAT(a.docdatefrom, '%Y-%m-%d') AS DOCDATEFROM,
          DATE_FORMAT(a.docdateto, '%Y-%m-%d') AS DOCDATETO,
          IFNULL(b.STATUS, 'O') AS STATUS,
          IFNULL(b.ISLOCKED, 0) AS ISLOCKED
        FROM postingperiods a
        LEFT JOIN postingperiodstatus b
          ON b.company = ?
          AND b.branch = ?
          AND b.periodcode = a.periodcode
        WHERE (YEAR(a.docdatefrom) = ? OR YEAR(a.docdateto) = ?)
          AND (
            IFNULL(b.ISLOCKED, 0) = 1
            OR IFNULL(b.STATUS, 'O') = 'C'
          )
        ORDER BY a.docdatefrom ASC
      `;

      const [rows] = (await bosSourceConn.execute(query, [
        company,
        branch,
        targetYear,
        targetYear,
      ])) as [any[], any];

      return (rows || []).map((row) => ({
        periodName: row.PERIODNAME,
        docDateFrom: row.DOCDATEFROM,
        docDateTo: row.DOCDATETO,
        status: row.STATUS,
        isLocked: Number(row.ISLOCKED),
      }));
    } catch (error: any) {
      logger.error(
        `[POSTING-PERIOD] Failed to fetch restricted periods: ${error.message}`,
      );
      throw new HttpException(
        `Failed to fetch restricted posting periods: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    } finally {
      try {
        await bosSourceConn.release();
      } catch (err) {
        console.error("Error releasing bosSourceConn:", err);
      }
    }
  }

  /**
   * Throws a 400 Bad Request if the period is locked or closed.
   */
  async assertPostingPeriodOpen(
    docDate: string,
    company = "CTGI",
    branch = "HO",
  ): Promise<PostingPeriodCheckResult> {
    const result = await this.checkPostingPeriod(docDate, company, branch);

    if (!result.isValid) {
      throw new HttpException(result.errorMessage!, HttpStatus.BAD_REQUEST);
    }

    return result;
  }
}