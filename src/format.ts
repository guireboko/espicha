import type { Finding, Report } from './types.js';

const LABEL: Record<Finding['kind'], string> = {
  clipped: 'CLIPPED',
  truncated: 'TRUNCATED',
  overlap: 'OVERLAP',
  spill: 'SPILL',
  'page-overflow': 'PAGE',
};

const short = (text: string, limit = 60): string => {
  const letters = [...text];
  return letters.length > limit ? `${letters.slice(0, limit - 3).join('')}...` : text;
};

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function what(finding: Finding): string {
  const { kind, pixels } = finding;
  const other = finding.against;
  const box = other?.selector === finding.selector ? 'its own box' : other?.selector;
  switch (kind) {
    case 'clipped':
      return `cut off by ${box}, ${pixels}px hidden`;
    case 'truncated':
      return `shortened by ${box}, and no tooltip has the full text`;
    case 'overlap':
      return `runs into ${other?.text ? `"${short(other.text, 40)}" ` : ''}${other?.selector}, by ${pixels}px`;
    case 'spill':
      return `sticks out of ${box} by ${pixels}px`;
    case 'page-overflow':
      return `makes the page scroll sideways by ${pixels}px`;
  }
}

function when({ length, fits, breaksAt }: Finding): string {
  if (breaksAt === length) return 'breaks at its own length, because of what changed around it';
  if (fits === breaksAt) return `has ${count(length, 'character')}, breaks at ${breaksAt} once the text around it has grown too`;
  return `has ${count(length, 'character')}, fits ${fits}, breaks at ${breaksAt}`;
}

/** The report as text. `pictures` gives the file name for a finding, when there is one. */
export function formatReport(report: Report, pictures?: (finding: Finding) => string | undefined): string {
  const { viewport, findings, stretched, leftAlone, lost, alreadyBroken, iframes } = report;
  const lines = [`${report.url}${viewport ? `  ${viewport.width}x${viewport.height}` : ''}`];
  for (const finding of findings) {
    lines.push('');
    lines.push(`  ${LABEL[finding.kind].padEnd(9)}  ${finding.text ? `"${short(finding.text)}"  ` : ''}${finding.selector}`);
    lines.push(`             ${what(finding)}`);
    if (finding.length > 0) lines.push(`             ${when(finding)}`);
    if (finding.similar > 0) lines.push(`             and ${finding.similar} more like this`);
    const picture = pictures?.(finding);
    if (picture) lines.push(`             ${picture}`);
  }
  if (findings.length > 0) lines.push('');
  const summary = findings.length === 0 ? 'nothing broke' : count(findings.length, 'problem');
  lines.push(`  ${count(stretched, 'text')} stretched, ${summary}`);
  if (leftAlone > 0) lines.push(`  ${count(leftAlone, 'text')} left as they are, such as code and brand names`.replace(/^  1 text left as they are/, '  1 text left as it is'));
  if (alreadyBroken > 0) lines.push(`  ${count(alreadyBroken, 'problem')} there before stretching, not reported`);
  if (lost > 0) lines.push(`  not checked: ${count(lost, 'text')} that the page changed back or removed`);
  if (iframes > 0) lines.push(`  not checked: ${count(iframes, 'iframe')}`);
  return `${lines.join('\n')}\n`;
}
