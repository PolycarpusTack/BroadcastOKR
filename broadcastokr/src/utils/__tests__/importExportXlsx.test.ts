/// <reference types="node" />
// Fixtures were written by exceljs 4.4 (the library this replaced), so the import tests read files from the old writer.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Goal, Task, KPI } from '../../types';

// Capture what the export hands the browser instead of saving it
const downloads: { data: BlobPart; name: string; type: string }[] = [];
vi.mock('../download', () => ({
  triggerDownload: (data: BlobPart, name: string, type: string) => { downloads.push({ data, name, type }); },
}));

const { parseFile, exportToExcel, downloadTemplate } = await import('../importExport');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fixture = (name: string) => new File([fs.readFileSync(path.join(__dirname, 'fixtures', name))], name);
const lastDownloadAsFile = () => {
  const d = downloads.at(-1)!;
  return new File([d.data], d.name, { type: d.type });
};

beforeEach(() => { downloads.length = 0; });

describe('xlsx import', () => {
  it('reads the shape the app itself writes: goals with key results, tasks, KPIs', async () => {
    const r = await parseFile(fixture('app-shape.xlsx'));
    expect(r.warnings).toEqual([]);
    expect(r.goals.map((g) => [g.title, g.period])).toEqual([
      ['Achieve 99.95% playout uptime', 'Q1 2026'],
      ['Launch kids section', 'Q2 2026'],
    ]);
    expect(r.goals[0].keyResults.map((k) => [k.title, k.start, k.target, k.current])).toEqual([
      ['Reduce outage minutes to <5/month', 30, 5, 15],
      ['Automate failover for 3 feeds', 0, 3, 1],
    ]);
    expect(r.tasks.map((t) => [t.title, t.status, t.priority, t.due, t.taskType])).toEqual([
      ['Clear rights for new drama series', 'todo', 'high', '2026-04-15', 'rights_clearance'],
      ['Update EPG metadata', 'in_progress', 'medium', '2026-03-31', 'schedule_change'],
    ]);
    expect(r.tasks[0].subtasks.map((s) => s.text)).toEqual(['Check contract terms', 'Contact distributor']);
    expect(r.kpis).toEqual([
      { name: 'Playout Uptime', unit: '%', direction: 'hi', target: 99.95, current: 99.8, trend: [99.5, 99.6, 99.7] },
      { name: 'Incident count', unit: 'n', direction: 'lo', target: 2, current: 5, trend: [9, 7, 5] },
    ]);
  });

  it('copes with a sheet edited in Excel: date and number cells, a formula, a blank row, padded headers', async () => {
    const r = await parseFile(fixture('edited-in-excel.xlsx'));
    expect(r.goals).toEqual([]);
    expect(r.tasks.map((t) => [t.title, t.description ?? '', t.status, t.priority])).toEqual([
      ['Date cell due', 'plain text', 'review', 'low'],
      // A formula cell imports as its value (exceljs handed over the cell object: "[object Object]")
      ['After a blank row', '2', 'done', 'critical'],
      ['42', '', 'todo', 'medium'],
    ]);
    expect(r.tasks[0].due).toBe('2026-05-20');
    expect(r.tasks[1].due).toBe('2026-06-01');
    expect(r.tasks[2].due).toMatch(/^\d{4}-\d{2}-\d{2}$/); // empty → two weeks from today
    expect(r.kpis.map((k) => [k.name, k.target, k.current])).toEqual([
      ['Numbers as numbers', 95, 88.5],
      ['Numbers as text', 30, 41],
    ]);
    expect(r.warnings).toEqual([
      'Sheet "Notes" was skipped — couldn\'t detect data type. Name it "Goals", "Tasks", or "KPIs".',
    ]);
  });

  it('turns a file that is not a workbook into an error, not a crash', async () => {
    await expect(parseFile(new File(['not a zip'], 'broken.xlsx'))).rejects.toThrow();
  });
});

describe('xlsx export', () => {
  it('the template round-trips through the importer', async () => {
    await downloadTemplate();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].name).toBe('BroadcastOKR_Template.xlsx');
    expect(downloads[0].type).toBe(XLSX);
    const r = await parseFile(lastDownloadAsFile());
    expect(r.warnings).toEqual([]);
    expect(r.goals.map((g) => g.title)).toEqual(['Achieve 99.95% playout uptime', 'Launch VRT MAX kids section']);
    expect(r.goals[1].keyResults.map((k) => [k.title, k.target])).toEqual([['Curate 200 titles', 200], ['Achieve 50k MAU in first month', 50000]]);
    expect(r.tasks.map((t) => [t.title, t.due, t.subtasks.length])).toEqual([
      ['Clear rights for new drama series', '2026-04-15', 3],
      ['Update EPG metadata for Q2', '2026-03-31', 0],
    ]);
    expect(r.kpis.map((k) => [k.name, k.target, k.current, k.trend])).toEqual([
      ['Playout Uptime', 99.95, 99.8, [99.5, 99.6, 99.7, 99.75, 99.8]],
      ['Ad Fill Rate', 95, 88, [80, 82, 85, 86, 88]],
    ]);
  });

  it('an export of the store round-trips through the importer', async () => {
    const goals = [{
      id: 1, title: 'Fill rate', status: 'on_track', progress: 0.5, owner: 1, channel: 0, period: 'Q3 2026',
      keyResults: [{ id: 'kr-1', title: 'Ads sold', start: 0, target: 80, current: 40, progress: 0.5, status: 'at_risk' }],
      clientIds: [], channelScope: [],
    }] as unknown as Goal[];
    const tasks = [{
      id: 7, title: 'Check, "quoted" & <escaped>', description: 'line', status: 'review', priority: 'low', assignee: 1,
      channel: 0, due: '2026-09-30', taskType: 'schedule_change', subtasks: [{ text: 'one', done: true }], channelScope: [],
    }] as unknown as Task[];
    const kpis: KPI[] = [{ name: 'Uptime', unit: '%', direction: 'hi', target: 99.9, current: 99.1, trend: [98, 99.1] }];
    await exportToExcel(goals, tasks, kpis);
    expect(downloads[0].name).toMatch(/^BroadcastOKR_Export_\d{4}-\d{2}-\d{2}\.xlsx$/);
    const r = await parseFile(lastDownloadAsFile());
    expect(r.goals.map((g) => [g.title, g.period])).toEqual([['Fill rate', 'Q3 2026']]);
    expect(r.goals[0].keyResults.map((k) => [k.title, k.start, k.target, k.current])).toEqual([['Ads sold', 0, 80, 40]]);
    expect(r.tasks.map((t) => [t.title, t.status, t.priority, t.due])).toEqual([['Check, "quoted" & <escaped>', 'review', 'low', '2026-09-30']]);
    expect(r.kpis).toEqual(kpis);
  });
});
