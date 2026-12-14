import type { DatabaseSync } from 'node:sqlite';

// 보안 소프트웨어 분류 납품요구의 물품 행 하나(모든 판매 업체). 시장 통계용이다.
export interface MarketRow {
  dlvrReqNo: string;
  chgOrd: number;
  prdctSno: string;
  // 판매 업체 상호(응답 그대로).
  corpName: string;
  // 규격명("품명, 제조사, 제품명, …")의 제조사. 형식이 다르면 빈 값.
  maker: string;
  receivedDate: string;
  demanderCode: string;
  demanderName: string;
  demanderKind: string;
  productId: string;
  productName: string;
  qty: number | null;
  amount: number | null;
  finalYn: boolean;
}

// 같은 키(납품요구번호, 변경차수, 물품순번, 판매 업체)는 갱신한다. 전체가 한 트랜잭션이다.
export function upsertMarket(db: DatabaseSync, rows: MarketRow[], now: string): void {
  const stmt = db.prepare(`
    INSERT INTO market_deliveries (dlvr_req_no, chg_ord, prdct_sno, corp_name, maker, received_date, demander_code, demander_name, demander_kind,
      product_id, product_name, qty, amount, final_yn, collected_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (dlvr_req_no, chg_ord, prdct_sno, corp_name) DO UPDATE SET
      maker = excluded.maker, received_date = excluded.received_date, demander_code = excluded.demander_code,
      demander_name = excluded.demander_name, demander_kind = excluded.demander_kind, product_id = excluded.product_id,
      product_name = excluded.product_name, qty = excluded.qty, amount = excluded.amount, final_yn = excluded.final_yn,
      collected_at = excluded.collected_at`);
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(
        r.dlvrReqNo, r.chgOrd, r.prdctSno, r.corpName, r.maker, r.receivedDate, r.demanderCode, r.demanderName, r.demanderKind,
        r.productId, r.productName, r.qty, r.amount, r.finalYn ? 1 : 0, now,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

// 접수일자 기간(양끝 포함)의 시장 행. (납품요구번호, 물품순번, 판매 업체)마다 한 행이며,
// 기간은 최초 접수일자로 판정하고 값(수량 · 금액 · 변경 차수)은 가장 큰 변경 차수의 것이다(delivery_requests와 같은 규칙, 취소는 수량 0).
export function listMarket(db: DatabaseSync, q: { from: string; to: string }): MarketRow[] {
  const rows = db
    .prepare(`
      WITH latest AS (
        SELECT m.*, (SELECT MIN(x.received_date) FROM market_deliveries x
                     WHERE x.dlvr_req_no = m.dlvr_req_no AND x.prdct_sno = m.prdct_sno AND x.corp_name = m.corp_name) AS first_received
        FROM market_deliveries m
        WHERE m.chg_ord = (SELECT MAX(x.chg_ord) FROM market_deliveries x
                           WHERE x.dlvr_req_no = m.dlvr_req_no AND x.prdct_sno = m.prdct_sno AND x.corp_name = m.corp_name)
      )
      SELECT * FROM latest
      WHERE first_received >= ? AND first_received <= ?
      ORDER BY first_received DESC, dlvr_req_no, prdct_sno, corp_name`)
    .all(q.from, q.to);
  return rows.map((r) => ({
    dlvrReqNo: String(r['dlvr_req_no']),
    chgOrd: Number(r['chg_ord']),
    prdctSno: String(r['prdct_sno']),
    corpName: String(r['corp_name']),
    maker: String(r['maker']),
    receivedDate: String(r['first_received']),
    demanderCode: String(r['demander_code']),
    demanderName: String(r['demander_name']),
    demanderKind: String(r['demander_kind']),
    productId: String(r['product_id']),
    productName: String(r['product_name']),
    qty: num(r['qty']),
    amount: num(r['amount']),
    finalYn: r['final_yn'] === 1,
  }));
}
