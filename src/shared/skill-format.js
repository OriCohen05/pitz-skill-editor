import { isMap, parseDocument } from 'yaml';
import { lexer, walkTokens } from 'marked';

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
  if (name === undefined || name === null || name === '') return 'חסר שם (name)';
  if (typeof name !== 'string') return 'השם (name) חייב להיות טקסט';
  if (name.length > NameMaxLength) return `השם ארוך מ-${NameMaxLength} תווים`;
  if (!NamePattern.test(name)) {
    return 'בשם מותר להשתמש רק באותיות אנגליות קטנות, ספרות ומקף בודד בין מילים';
  }
  if (ReservedDeviceName.test(name)) return 'השם שמור ל-Windows ולא יכול לשמש כתיקייה';
  return null;
}

export function getDescriptionProblem(description) {
  if (description === undefined || description === null) return 'חסר תיאור (description)';
  if (typeof description !== 'string') return 'התיאור (description) חייב להיות טקסט';
  if (description.trim() === '') return 'חסר תיאור (description)';
  if (description.length > DescriptionMaxLength) {
    return `התיאור ארוך מ-${DescriptionMaxLength} תווים`;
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

export function toLocalPath(href) {
  if (!href || ExternalLink.test(href)) return null;
  const path = href.split(/[?#]/)[0];
  try {
    return normalizeRelativePath(decodeURIComponent(path));
  } catch {
    return normalizeRelativePath(path);
  }
}

export function getLocalLinks(body) {
  const links = new Set();
  walkTokens(lexer(body), (token) => {
    if (token.type === 'link' || token.type === 'image') {
      const path = toLocalPath(token.href);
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
    add('error', 'frontmatter', 'אין frontmatter: הקובץ צריך להתחיל בשורה ---');
  } else if (skill.status === 'unclosed') {
    add('error', 'frontmatter', 'ה-frontmatter לא נסגר: חסרה שורת --- אחרי השדות');
  } else if (skill.status === 'not-map') {
    add('error', 'frontmatter', 'ה-frontmatter צריך להכיל שדות בצורה key: value');
  } else if (skill.status === 'invalid') {
    add('error', 'frontmatter', `YAML לא תקין בשורה ${skill.line}`, skill.detail);
  } else {
    const { name, description, compatibility, metadata, license } = skill.fields;
    const nameProblem = getNameProblem(name);
    const descriptionProblem = getDescriptionProblem(description);
    if (nameProblem) add('error', 'name', nameProblem);
    if (descriptionProblem) add('error', 'description', descriptionProblem);
    if (!nameProblem && folderName !== undefined && name !== folderName) {
      add('error', 'folder', `השם שונה משם התיקייה (${folderName})`);
    }
    if (compatibility !== undefined) {
      if (typeof compatibility !== 'string' || compatibility.trim() === '') {
        add('error', 'compatibility', 'השדה compatibility חייב להיות טקסט לא ריק');
      } else if (compatibility.length > CompatibilityMaxLength) {
        add('error', 'compatibility', `השדה compatibility ארוך מ-${CompatibilityMaxLength} תווים`);
      }
    }
    if (license !== undefined && typeof license !== 'string') {
      add('error', 'license', 'השדה license חייב להיות טקסט');
    }
    if (
      metadata !== undefined &&
      (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))
    ) {
      add('error', 'metadata', 'השדה metadata חייב להכיל שדות בצורה key: value');
    }
  }

  if (fileName !== SkillFileName) {
    add('warning', 'file', `שם הקובץ צריך להיות ${SkillFileName}, ולא ${fileName}`);
  }
  if (skill.status !== 'unclosed') {
    if (skill.body.trim() === '') {
      add('warning', 'body', 'אין הוראות בגוף הקובץ');
    } else if (skill.body.split('\n').length > BodyMaxLines) {
      add('warning', 'body', `יותר מ-${BodyMaxLines} שורות: כדאי להעביר פרטים לקבצים נלווים`);
    }
    const placeholders = skill.body.split(PlaceholderMark).length - 1;
    if (placeholders > 0) {
      add('warning', 'body', `נשארו מקומות להשלמה מהתבנית: ${placeholders}`);
    }
    if (files) {
      const known = new Set(files);
      for (const link of getLocalLinks(skill.body)) {
        if (!known.has(link)) add('warning', 'link', `קישור לקובץ שלא קיים: ${link}`);
      }
    }
  }
  return issues;
}
