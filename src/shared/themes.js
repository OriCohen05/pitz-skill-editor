export const Themes = [
  { id: 'original', label: 'Original', logo: 'pitzuach_original.png' },
  { id: 'dusty-pink', label: 'Liel Mode', logo: 'pitzuach_dusty-pink.png' },
  { id: 'burnt-orange', label: 'Burnt Orange', logo: 'pitzuach_burnt-orange.png' },
  { id: 'walnut', label: 'Walnut', logo: 'pitzuach_walnut.png' },
  { id: 'petrol', label: 'Petrol', logo: 'pitzuach_petrol.png' },
  { id: 'cobalt', label: 'Cobalt', logo: 'pitzuach_cobalt.png' },
  { id: 'navy-copper', label: 'Navy & Copper', logo: 'pitzuach_navy-copper.png' },
  { id: 'plum', label: 'Plum', logo: 'pitzuach_plum.png' },
];

export function resolveTheme(id) {
  return Themes.find((theme) => theme.id === id) ?? Themes[0];
}

export function resolveDirection(direction) {
  return ['auto', 'rtl', 'ltr'].includes(direction) ? direction : 'auto';
}
