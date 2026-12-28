import { isMap, parseDocument } from 'yaml';
import { lexer, walkTokens } from 'marked';
import { t } from './i18n.js';

export const NameMaxLength = 64;
export const DescriptionMaxLength = 1024;
export const CompatibilityMaxLength = 500;
export const BodyMaxLines = 500;
export const SkillFileName = 'SKILL.md';
export const PlaceholderMark = '[להשלים:';

const NamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ReservedDeviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const ExternalLink = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i;
const DocumentOptions = { prettyErrors: false, strict: true, uniqueKeys: true };

export function splitSkill(raw) {
  const lines = raw.split('\n');
  if (lines[0].trimEnd() !== '---') {
    return { hasFrontmatter: false, closed: true, yaml: '', body: raw };
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (end === -1) {
    return { hasFrontmatter: true, closed: false, yaml: lines.slice(1).join('\n'), body: '' };
  }
  return {
    hasFrontmatter: true,
    closed: true,
    yaml: lines.slice(1, end).join('\n'),
    body: lines
      .slice(end + 1)
      .join('\n')
      .replace(/^\n+/, ''),
  };
}

export function joinSkill(yaml, body) {
  const header = yaml.replace(/\n+$/, '');
  const content = body.replace(/^\n+/, '');
  return `---\n${header}${header ? '\n' : ''}---\n${content ? `\n${content}` : ''}`;
}

export function readSkill(raw) {
  const parts = splitSkill(raw);
  if (!parts.hasFrontmatter) {
    return { ...parts, status: 'missing', fields: {} };
  }
  if (!parts.closed) {
    return { ...parts, status: 'unclosed', fields: {} };
  }
  const document = parseDocument(parts.yaml, DocumentOptions);
  if (document.errors.length > 0) {
    const [error] = document.errors;
    const line = parts.yaml.slice(0, error.pos[0]).split('\n').length + 1;
    return { ...parts, status: 'invalid', line, detail: error.message, fields: {} };
  }
  if (document.contents !== null && !isMap(document.contents)) {
    return { ...parts, status: 'not-map', fields: {} };
  }
  try {
    return { ...parts, status: 'ok', fields: document.toJS() ?? {} };
  } catch (error) {
    return { ...parts, status: 'invalid', line: 2, detail: error.message, fields: {} };
  }
}

export function setSkillField(raw, key, value) {
  const { status, yaml, body } = readSkill(raw);
  if (status === 'missing') {
    return setSkillField(joinSkill('', raw), key, value);
  }
  if (status !== 'ok') {
    throw new Error('frontmatter is not editable');
  }
  const document = parseDocument(yaml, DocumentOptions);
  document.set(key, value);
  return joinSkill(document.toString({ lineWidth: 0 }), body);
}

export function setSkillBody(raw, body) {
  const parts = splitSkill(raw);
  return parts.hasFrontmatter && parts.closed ? joinSkill(parts.yaml, body) : body;
}

export function buildSkill({ name, description, body }) {
  return setSkillField(
    setSkillField(joinSkill('', body), 'name', name),
    'description',
    description,
  );
}

export function getNameProblem(name) {
  if (name === undefined || name === null || name === '') return t('Name is missing');
  if (typeof name !== 'string') return t('Name must be text');
  if (name.length > NameMaxLength)
    return t('Name is longer than {NameMaxLength} characters', { NameMaxLength });
  if (!NamePattern.test(name)) {
    return t('Use only lowercase English letters, digits and single hyphens between words');
  }
  if (ReservedDeviceName.test(name))
    return t('Windows reserves this name, so it cannot be a folder');
  return null;
}

export function getDescriptionProblem(description) {
  if (description === undefined || description === null) return t('Description is missing');
  if (typeof description !== 'string') return t('Description must be text');
  if (description.trim() === '') return t('Description is missing');
  if (description.length > DescriptionMaxLength) {
    return t('Description is longer than {DescriptionMaxLength} characters', {
      DescriptionMaxLength,
    });
  }
  return null;
}

export function normalizeRelativePath(path) {
  const segments = [];
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function isExternalLink(href) {
  return ExternalLink.test(href);
}

export function isMarkdownPath(path) {
  return /\.(?:md|markdown|mdx)$/i.test(path);
}

export function joinPath(folder, path) {
  return folder === '' || folder === '.' ? path : `${folder}/${path}`;
}

export function resolveLink(folder, href) {
  if (!href || ExternalLink.test(href)) return null;
  const path = href.split(/[?#]/)[0];
  try {
    return normalizeRelativePath(joinPath(folder, decodeURIComponent(path)));
  } catch {
    return normalizeRelativePath(joinPath(folder, path));
  }
}

const ReferencePatterns = [
  /\[[^\]\n]*\]\(<?([^)>\n]+?)>?(?:\s+"[^"\n]*")?\)/g,
  /`([^`\n]+)`/g,
  /"([^"\n]+)"/g,
  /'([^'\n]+)'/g,
  /([^\s`'"“”‘’״׳()[\]{}<>|*,;:!?]+)/g,
  /([\w.][\w.\\/-]*\.\w+)/g,
];

export function getReferencesAt(text, offset) {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  const end = text.indexOf('\n', offset);
  const line = text.slice(start, end === -1 ? undefined : end);
  const column = offset - start;
  return ReferencePatterns.flatMap((pattern) =>
    [...line.matchAll(pattern)]
      .filter(({ 0: match, index }) => index <= column && column <= index + match.length)
      .map(([, reference]) => reference.trim().replace(/\.+$/, '')),
  );
}

export function findReferencedFile(href, folders, paths) {
  const lookup = new Map(paths.map((path) => [path.toLowerCase(), path]));
  for (const folder of folders) {
    const exact = lookup.get(resolveLink(folder, href)?.toLowerCase());
    if (exact) return exact;
  }
  const name = resolveLink('', href.replace(/^(?:\.{1,2}[\\/])+/, ''))?.toLowerCase();
  if (!name?.includes('.')) return undefined;
  const base = folders[0].split('/');
  const getDistance = (path) => {
    const parts = path.split('/').slice(0, -1);
    const shared = parts.findIndex((part, index) => part !== base[index]);
    return base.length + parts.length - 2 * (shared === -1 ? parts.length : shared);
  };
  return paths
    .filter((path) => path.toLowerCase().endsWith(`/${name}`))
    .toSorted((a, b) => getDistance(a) - getDistance(b) || a.localeCompare(b, 'en'))[0];
}

export function getLocalLinks(body) {
  const links = new Set();
  walkTokens(lexer(body), (token) => {
    if (token.type === 'link' || token.type === 'image') {
      const path = resolveLink('', token.href);
      if (path) links.add(path);
    }
  });
  return [...links];
}

export function validateSkill({ raw, folderName, fileName = SkillFileName, files }) {
  const issues = [];
  const add = (level, field, message, detail = '') =>
    issues.push({ level, field, message, detail });
  const skill = readSkill(raw);

  if (skill.status === 'missing') {
    add('error', 'frontmatter', t('No frontmatter: the file must start with a --- line'));
  } else if (skill.status === 'unclosed') {
    add('error', 'frontmatter', t('Frontmatter is not closed: add a --- line after the fields'));
  } else if (skill.status === 'not-map') {
    add('error', 'frontmatter', t('Frontmatter must contain key: value fields'));
  } else if (skill.status === 'invalid') {
    add(
      'error',
      'frontmatter',
      t('Invalid YAML on line {line}', { line: skill.line }),
      skill.detail,
    );
  } else {
    const { name, description, compatibility, metadata, license } = skill.fields;
    const nameProblem = getNameProblem(name);
    const descriptionProblem = getDescriptionProblem(description);
    if (nameProblem) add('error', 'name', nameProblem);
    if (descriptionProblem) add('error', 'description', descriptionProblem);
    if (!nameProblem && folderName !== undefined && name !== folderName) {
      add(
        'error',
        'folder',
        t('Name does not match the folder name ({folderName})', { folderName }),
      );
    }
    if (compatibility !== undefined) {
      if (typeof compatibility !== 'string' || compatibility.trim() === '') {
        add('error', 'compatibility', t('compatibility must be non-empty text'));
      } else if (compatibility.length > CompatibilityMaxLength) {
        add(
          'error',
          'compatibility',
          t('compatibility is longer than {CompatibilityMaxLength} characters', {
            CompatibilityMaxLength,
          }),
        );
      }
    }
    if (license !== undefined && typeof license !== 'string') {
      add('error', 'license', t('license must be text'));
    }
    if (
      metadata !== undefined &&
      (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))
    ) {
      add('error', 'metadata', t('metadata must contain key: value fields'));
    }
  }

  if (fileName !== SkillFileName) {
    add(
      'warning',
      'file',
      t('The file must be named {SkillFileName}, not {fileName}', { SkillFileName, fileName }),
    );
  }
  if (skill.status !== 'unclosed') {
    if (skill.body.trim() === '') {
      add('warning', 'body', t('The file has no instructions'));
    } else if (skill.body.split('\n').length > BodyMaxLines) {
      add(
        'warning',
        'body',
        t('More than {BodyMaxLines} lines: consider moving details to separate files', {
          BodyMaxLines,
        }),
      );
    }
    const placeholders = skill.body.split(PlaceholderMark).length - 1;
    if (placeholders > 0) {
      add(
        'warning',
        'body',
        t('Template placeholders left to fill in: {placeholders}', { placeholders }),
      );
    }
    if (files) {
      const known = new Set(files);
      for (const link of getLocalLinks(skill.body)) {
        if (!known.has(link)) add('warning', 'link', t('Link to a missing file: {link}', { link }));
      }
    }
  }
  return issues;
}
