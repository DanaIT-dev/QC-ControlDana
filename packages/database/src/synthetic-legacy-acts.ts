import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import ExcelJS from 'exceljs';

export const SYNTHETIC_OBJECT_NAME = 'ЖК «Лазурная гавань» (синтетика)';
export const SYNTHETIC_CUSTOMER_NAME = 'ООО «Северная синтетика»';
export const SYNTHETIC_LIABLE_NAME = 'ООО «Теплосинтез»';
export const SYNTHETIC_MATCHED_ENGINEER = 'Громов П.К.';
export const SYNTHETIC_UNMATCHED_ENGINEER = 'Лазурный Н.Н.';
export const SYNTHETIC_AMBIGUOUS_ENGINEER = 'Беркутов А.Б.';
export const SYNTHETIC_AMBIGUOUS_OBJECT = 'ЖК «Южный контур» (синтетика)';
export const SYNTHETIC_VOLUME_ACTS = 120;
export const SYNTHETIC_MULTI_ROOM = 'кв. 12';
export const SYNTHETIC_MULTI_ROOM_EDITED = 'кв. 12 правка';
export const SYNTHETIC_SECOND_ROOM = 'кв. 12а';
export const SYNTHETIC_UNMATCHED_ROOM = 'кв. 224-синтетика';
export const SYNTHETIC_ISSUED_ON = '2024-03-15';
export const SYNTHETIC_VOLUME_ISSUED_ON = '2022-05-10';
export const SYNTHETIC_PROGRESS_ISSUED_ON = '2023-11-20';
export const SYNTHETIC_DEFECT_A = 'Синтетическая течь стояка';
export const SYNTHETIC_DEFECT_B = 'Синтетическая трещина штукатурки';
export const SYNTHETIC_MULTI_URL = 'https://bitrix.bir.by/doc/synthetic-multi';
export const SYNTHETIC_UNMATCHED_URL = 'https://bitrix.bir.by/doc/synthetic-unmatched';
export const SYNTHETIC_PROGRESS_URL = 'https://bitrix.bir.by/doc/synthetic-progress';
export const SYNTHETIC_HOLD_URL = 'https://bitrix.bir.by/doc/synthetic-hold';
export const SYNTHETIC_AMBIGUOUS_URL = 'https://bitrix.bir.by/doc/synthetic-ambiguous';

/**
 * Independent oracle for the synthetic workbook.
 * Core rows are 3 acts and 4 defects. Volume rows add one act and one defect each.
 * These totals are not derived from the importer.
 */
export const SYNTHETIC_IMPORT_EXPECTED = {
  acts: 123,
  defects: 124,
  engineerLinks: 123,
  unresolvedEngineerReferences: 1,
} as const;

const HEADERS = [
  '№ акта',
  'Форма акта',
  'Статус',
  'Объект',
  'Адрес объекта',
  'Номер / наименование помещения',
  'Вид дефекта',
  'Заказчик',
  'Виновная организация',
  'Ответственный инженер',
  'Дата составления',
  'Срок устранения',
  'Претензия',
  'Срок устранения по претензии',
  'Третья сторона (предложение А)',
  'Цена (предложение А)',
  'Третья сторона (предложение Б)',
  'Цена (предложение Б)',
  'Третья сторона (предложение В)',
  'Цена (предложение В)',
  'Срок устранения третьей ст.',
  'Ссылка на документ',
  'Примечания',
] as const;

type Cell = ExcelJS.CellValue;

interface SyntheticActRow {
  number: string;
  status: string | null;
  objectName: string;
  location: string;
  defect: string;
  customer: string;
  liable: string;
  engineer: string;
  issuedOn: string;
  deadline: string;
  url: string;
}

function documentLink(url: string): Cell {
  return { text: url, hyperlink: url };
}

function rowOf(input: SyntheticActRow): Cell[] {
  const row: Cell[] = [
    input.number,
    'С-23',
    input.status,
    input.objectName,
    { formula: 'IFERROR(VLOOKUP(D4,#REF!,2,FALSE),"")' },
    input.location,
    input.defect,
    input.customer,
    input.liable,
    input.engineer,
    input.issuedOn,
    input.deadline,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    documentLink(input.url),
    null,
  ];
  if (row.length !== HEADERS.length) {
    throw new Error(`Synthetic row has ${row.length} cells`);
  }
  return row;
}

function sharedParty(engineer: string, location: string, defect: string) {
  return {
    objectName: SYNTHETIC_OBJECT_NAME,
    customer: SYNTHETIC_CUSTOMER_NAME,
    liable: SYNTHETIC_LIABLE_NAME,
    engineer,
    location,
    defect,
  };
}

export function syntheticMainRows(): Cell[][] {
  const rows = [
    rowOf({
      number: 'СИН-1',
      status: null,
      issuedOn: SYNTHETIC_ISSUED_ON,
      deadline: '2024-04-02',
      url: SYNTHETIC_MULTI_URL,
      ...sharedParty(SYNTHETIC_MATCHED_ENGINEER, SYNTHETIC_MULTI_ROOM, SYNTHETIC_DEFECT_A),
    }),
    rowOf({
      number: 'СИН-1',
      status: null,
      issuedOn: SYNTHETIC_ISSUED_ON,
      deadline: 'Не установлен',
      url: SYNTHETIC_MULTI_URL,
      ...sharedParty(SYNTHETIC_MATCHED_ENGINEER, SYNTHETIC_SECOND_ROOM, SYNTHETIC_DEFECT_B),
    }),
    rowOf({
      number: 'СИН-2',
      status: null,
      issuedOn: '2024-06-01',
      deadline: 'Не установлен',
      url: SYNTHETIC_UNMATCHED_URL,
      ...sharedParty(SYNTHETIC_UNMATCHED_ENGINEER, SYNTHETIC_UNMATCHED_ROOM, SYNTHETIC_DEFECT_A),
    }),
    rowOf({
      number: 'СИН-3',
      status: 'В работе',
      issuedOn: SYNTHETIC_PROGRESS_ISSUED_ON,
      deadline: 'Не установлен',
      url: SYNTHETIC_PROGRESS_URL,
      ...sharedParty(SYNTHETIC_MATCHED_ENGINEER, '-', SYNTHETIC_DEFECT_B),
    }),
  ];
  for (let index = 1; index <= SYNTHETIC_VOLUME_ACTS; index += 1) {
    const padded = String(index).padStart(3, '0');
    rows.push(
      rowOf({
        number: `СИН-V${padded}`,
        status: null,
        issuedOn: SYNTHETIC_VOLUME_ISSUED_ON,
        deadline: 'Не установлен',
        url: `https://bitrix.bir.by/doc/synthetic-volume-${padded}`,
        ...sharedParty(SYNTHETIC_MATCHED_ENGINEER, `Помещение V${padded}`, SYNTHETIC_DEFECT_A),
      }),
    );
  }
  return rows;
}

export function syntheticAmbiguousRows(): Cell[][] {
  return [
    rowOf({
      number: 'СИН-А',
      status: null,
      objectName: SYNTHETIC_AMBIGUOUS_OBJECT,
      location: 'кв. 7',
      defect: SYNTHETIC_DEFECT_A,
      customer: SYNTHETIC_CUSTOMER_NAME,
      liable: SYNTHETIC_LIABLE_NAME,
      engineer: SYNTHETIC_AMBIGUOUS_ENGINEER,
      issuedOn: '2021-02-02',
      deadline: 'Не установлен',
      url: SYNTHETIC_AMBIGUOUS_URL,
    }),
  ];
}

export function syntheticHoldRows(): Cell[][] {
  return [
    rowOf({
      number: 'СИН-HOLD',
      status: null,
      issuedOn: '2021-08-08',
      deadline: 'Не установлен',
      url: SYNTHETIC_HOLD_URL,
      ...sharedParty(SYNTHETIC_MATCHED_ENGINEER, 'кв. удержание', SYNTHETIC_DEFECT_A),
    }),
  ];
}

async function writeSheet(filePath: string, rows: Cell[][]): Promise<void> {
  mkdirSync(dirname(filePath), { recursive: true });
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Реестр актов');
  sheet.getCell(1, 1).value = 'Синтетический реестр';
  HEADERS.forEach((header, index) => {
    sheet.getCell(2, index + 1).value = header;
  });
  rows.forEach((row, rowIndex) => {
    row.forEach((value, columnIndex) => {
      sheet.getCell(rowIndex + 4, columnIndex + 1).value = value;
    });
  });
  await workbook.xlsx.writeFile(filePath);
}

export async function writeSyntheticLegacyActsWorkbooks(directory: string): Promise<{
  main: string;
  ambiguous: string;
  hold: string;
}> {
  const main = join(directory, 'synthetic-legacy-acts.xlsx');
  const ambiguous = join(directory, 'synthetic-legacy-ambiguous.xlsx');
  const hold = join(directory, 'synthetic-legacy-hold.xlsx');
  await writeSheet(main, syntheticMainRows());
  await writeSheet(ambiguous, syntheticAmbiguousRows());
  await writeSheet(hold, syntheticHoldRows());
  return { main, ambiguous, hold };
}
