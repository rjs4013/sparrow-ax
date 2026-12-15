import type { DeliveryRow } from '../db/deliveries.ts';
import type { MarketRow } from '../db/market.ts';
import type { Matcher } from '../filters/contracts.ts';
import { monthRanges, type IsoDate } from '../filters/dates.ts';
import { field, G2bResponseError } from '../g2b/response.ts';
import { fetchAll, PRODUCT_NAME, type FetchPage } from './contracts.ts';
import { toNumber } from './format.ts';

// 나라장터쇼핑몰 납품요구 상세. 한 쪽 최대 999행, 접수일자 구간은 한 달까지 확인했다 (WO-20261028-11).
const OP = 'getDlvrReqDtlInfoList';
const ROWS = 999;

export interface DeliveryStats {
  fetched: number;
  companyMatched: number;
  categoryMismatch: number;
  // 식별번호가 업체의 확인 대상 목록에 없어 저장하지 않은 행 수.
  unlisted: number;
  // 시장 전체(업체 구분 없이 분류번호가 맞는 행)로 모은 행 수와, 접수일자 · 변경 차수 형식이 이상해 건너뛴 행 수.
  marketRows: number;
  marketSkipped: number;
}

const compact = (d: IsoDate) => d.replaceAll('-', '');

const format = (message: string): never => {
  throw new G2bResponseError(`나라장터 응답 형식 오류: ${message}`);
};

// 접수일자 구간(달력 월 단위) + 품명 필터로 납품요구 물품 행을 받아 우리 업체 · 분류번호 것만 저장 행으로 바꾼다.
// 업체는 규격명의 제조사(표시 이름 정확 일치)를 먼저 보고, 없으면 판매 업체 상호 정확 일치로 판정한다(재판매 건도 제조사 실적이다, 판매 업체명은 그대로 저장).
// 분류번호는 8자리 정확 일치다. 식별번호가 있는데 그 업체의 확인 대상 목록에 없는 행(목록 밖)은 저장하지 않고 세기만 한다(사람 결정, 2026-12-15).
// 식별번호가 비어 있는 행은 목록 안팎을 판정할 수 없어 저장한다(화면에 "제품 정보 없음"으로 보인다).
export async function collectDeliveries(
  deps: { fetchPage: FetchPage; matcher: Matcher; log?: (message: string) => void },
  range: { from: IsoDate; to: IsoDate },
): Promise<{ rows: DeliveryRow[]; market: MarketRow[]; stats: DeliveryStats }> {
  const { matcher } = deps;
  const stats: DeliveryStats = { fetched: 0, companyMatched: 0, categoryMismatch: 0, unlisted: 0, marketRows: 0, marketSkipped: 0 };
  const rows: DeliveryRow[] = [];
  const market: MarketRow[] = [];
  const seen = new Set<string>();

  for (const month of monthRanges(range.from, range.to)) {
    const items = await fetchAll(deps.fetchPage, OP, {
      inqryDiv: 1, inqryBgnDate: compact(month.from), inqryEndDate: compact(month.to), prdctClsfcNoNm: PRODUCT_NAME, numOfRows: ROWS,
    });
    deps.log?.(`${month.from} ~ ${month.to}: ${items.length}행 수신`);

    for (const it of items) {
      const dlvrReqNo = field(it, 'dlvrReqNo');
      const chgText = field(it, 'dlvrReqChgOrd');
      const prdctSno = field(it, 'prdctSno');
      const key = `${dlvrReqNo}|${chgText}|${prdctSno}|${field(it, 'corpNm')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      stats.fetched++;

      // 시장 전체: 우리 업체인지와 무관하게 분류번호가 맞는 행을 모은다(형식이 이상한 행은 시장 쪽에서는 멈추지 않고 건너뛴다).
      if (matcher.isMonitoredCategory(field(it, 'prdctClsfcNo'))) {
        const date = field(it, 'dlvrReqRcptDate');
        const ord = chgText === '' ? 0 : Number(chgText);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(ord)) {
          stats.marketSkipped++;
        } else {
          stats.marketRows++;
          market.push({
            dlvrReqNo, chgOrd: ord, prdctSno, corpName: field(it, 'corpNm'), maker: (field(it, 'prdctIdntNoNm').split(',')[1] ?? '').trim(),
            receivedDate: date, demanderCode: field(it, 'dminsttCd'), demanderName: field(it, 'dminsttNm'), demanderKind: field(it, 'dmndInsttDivNm'),
            productId: field(it, 'prdctIdntNo'), productName: field(it, 'prdctIdntNoNm'), qty: toNumber(field(it, 'prdctQty')),
            amount: toNumber(field(it, 'prdctAmt')), finalYn: field(it, 'fnlDlvrReqYn') === 'Y',
          });
        }
      }

      const companyId = matcher.matchManufacturer(field(it, 'prdctIdntNoNm')) ?? matcher.matchCompany(field(it, 'corpNm'));
      if (companyId === undefined) continue;
      stats.companyMatched++;
      if (!matcher.isMonitoredCategory(field(it, 'prdctClsfcNo'))) {
        stats.categoryMismatch++;
        continue;
      }

      const receivedDate = field(it, 'dlvrReqRcptDate');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate)) format(`접수일자 형식이 다릅니다 (${dlvrReqNo})`);
      const chgOrd = chgText === '' ? 0 : Number(chgText);
      if (!Number.isInteger(chgOrd)) format(`변경 차수가 숫자가 아닙니다 (${dlvrReqNo})`);

      const productId = field(it, 'prdctIdntNo');
      const check = productId === '' ? { verified: false, idConflict: false } : matcher.checkProduct(companyId, productId);
      if (productId !== '' && !check.verified) {
        stats.unlisted++;
        continue;
      }
      rows.push({
        dlvrReqNo,
        requestName: field(it, 'dlvrReqNm'),
        chgOrd,
        prdctSno,
        companyId,
        companyName: field(it, 'corpNm'),
        bizNo: field(it, 'cntrctCorpBizno'),
        receivedDate,
        demanderCode: field(it, 'dminsttCd'),
        demanderName: field(it, 'dminsttNm'),
        demanderKind: field(it, 'dmndInsttDivNm'),
        productClassNo: field(it, 'prdctClsfcNo'),
        productClassName: field(it, 'prdctClsfcNoNm'),
        productId,
        productName: field(it, 'prdctIdntNoNm'),
        unitPrice: toNumber(field(it, 'prdctUprc')),
        qty: toNumber(field(it, 'prdctQty')),
        amount: toNumber(field(it, 'prdctAmt')),
        deadline: field(it, 'dlvrTmlmtDate'),
        contractNo: field(it, 'cntrctNo'),
        contractStyle: field(it, 'cntrctCnclsStleNm'),
        finalYn: field(it, 'fnlDlvrReqYn') === 'Y',
        incdecQty: toNumber(field(it, 'incdecQty')),
        incdecAmt: toNumber(field(it, 'incdecAmt')),
        verified: check.verified,
        idConflict: check.idConflict,
      });
    }
  }
  return { rows, market, stats };
}
