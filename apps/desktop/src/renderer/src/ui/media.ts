export function mediaUrl(rel: string): string {
  return `dc-media://media/${rel.split('/').map(encodeURIComponent).join('/')}`
}
