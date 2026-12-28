export const Themes = [
  { id: 'original', label: 'מקורי', logo: 'pitzuach_original.png' },
  { id: 'dusty-pink', label: 'ליאל מוד', logo: 'pitzuach_dusty-pink.png' },
  { id: 'burnt-orange', label: 'כתום שרוף', logo: 'pitzuach_burnt-orange.png' },
  { id: 'walnut', label: 'אגוז', logo: 'pitzuach_walnut.png' },
  { id: 'petrol', label: 'פטרול', logo: 'pitzuach_petrol.png' },
  { id: 'cobalt', label: 'קובלט', logo: 'pitzuach_cobalt.png' },
  { id: 'navy-copper', label: 'נייבי ונחושת', logo: 'pitzuach_navy-copper.png' },
  { id: 'plum', label: 'שזיף', logo: 'pitzuach_plum.png' },
];

export function resolveTheme(id) {
  return Themes.find((theme) => theme.id === id) ?? Themes[0];
}
