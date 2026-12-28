# pitzuach-skill-editor

עורך skills (קובצי `SKILL.md`) לצוות פיצוח. קובץ exe נייד אחד ל-Windows, שעובד בלי אינטרנט, בלי התקנה ובלי הרשאות admin.

## הפעלה

הקובץ מועבר לרשת בשם `pitzuach-skill-editor.txt`. **זה קובץ הפעלה של Windows (exe), לא קובץ טקסט**, והסיומת שונתה לצורך ההעברה בלבד.

1. מוודאים שה-SHA-256 זהה לערך שנמסר: `Get-FileHash pitzuach-skill-editor.txt`
2. משנים את הסיומת ל-`.exe`. אם הסיומת לא מוצגת, מסמנים בסייר הקבצים **תצוגה ← סיומות שמות קבצים**.
3. לחיצה כפולה.

דרישות: Windows 10 ומעלה, 64-bit.

- הקובץ לא חתום דיגיטלית, ולכן ייתכן ש-SmartScreen יציג אזהרה.
- exe נייד נפרס בכל הפעלה ל-`%TEMP%\pitzuach-skill-editor-1.0.0`. אם AppLocker או WDAC חוסמים הרצה משם, צריך לאשר את הקובץ.

## מה יש בעורך

- ספרייה: פתיחת תיקייה, חיפוש, יצירה מתבנית, שכפול, ומחיקה לסל המיחזור אחרי אישור.
- טופס לשם ולתיאור, עורך md עם תצוגה חיה, ולשונית לעריכת הקובץ המלא.
- בדיקת מבנה: frontmatter, שדות חסרים, התאמה לשם התיקייה וקישורים שבורים.
- קבצים נלווים: יצירה, הוספה מהמחשב, עריכה ומחיקה, וייצוא התיקייה כולה ל-zip.

## אבטחת מידע

- אין בקשות רשת, טלמטריה או עדכון אוטומטי. בקשות הממשק נחסמות ב-CSP וב-`webRequest`, פענוח שמות מתחם מנוטרל, ובודק האיות (שמוריד מילונים) כבוי.
- הממשק רץ ב-sandbox עם `contextIsolation` ובלי Node. ה-Markdown עובר ניקוי ב-DOMPurify.
- פעולות הקבצים מוגבלות לתיקייה שנפתחה. קישורים סימבוליים שיוצאים ממנה נחסמים.
- מחוץ לתיקיית ה-skills נשמרים רק הנתיב האחרון שנפתח וקובצי הפרופיל של Chromium, ב-`%APPDATA%\pitzuach-skill-editor`.

### מה נכנס ל-exe

| רכיב | גרסה | רישיון | תפקיד |
| --- | --- | --- | --- |
| `electron` (כולל Chromium ו-Node.js) | 45.8.2 | MIT, ורישיונות הרכיבים ב-`LICENSES.chromium.html` | מעטפת האפליקציה |
| `marked` | 18.4.4 | MIT | המרת Markdown |
| `dompurify` | 3.5.2 | MPL-2.0 OR Apache-2.0 | ניקוי HTML |
| `yaml` | 2.9.1 | ISC | קריאת frontmatter |
| `fflate` | 0.8.4 | MIT | יצירת zip |

### כלי פיתוח שלא נכנסים ל-exe

| רכיב | גרסה | רישיון | תפקיד |
| --- | --- | --- | --- |
| `electron-builder` | 26.18.0 | MIT | בניית ה-exe (עם NSIS 3.0.4.1, ברישיון zlib/libpng, שקוד ההפעלה שלו נכלל בקובץ) |
| `playwright-core` | 1.63.0 | Apache-2.0 | בדיקות |

הגרסאות נעולות ב-`bun.lock`. הרשימה המלאה, כולל תלויות עקיפות, נמצאת ב-[THIRD_PARTY.md](THIRD_PARTY.md).

## פיתוח

```bash
bun install --frozen-lockfile
bun run start
bun run test
bun run test:e2e
bun run dist
```

ה-exe נוצר ב-`release/pitzuach-skill-editor.exe`.
