export type SettingsSection = 'menu' | 'profile' | 'privacy' | 'security' | 'devices' | 'appearance' | 'language' | 'plugins' | 'about';
export type Route =
  | { name: 'chats' }
  | { name: 'chat'; id: string }
  | { name: 'contact'; id: string }
  | { name: 'group'; id: string; channelId?: string }
  | { name: 'group-new' }
  | { name: 'group-info'; id: string }
  | { name: 'requests' }
  | { name: 'add'; id?: string }
  | { name: 'link'; payload: string }
  | { name: 'settings'; section: SettingsSection };

const SECTIONS: readonly SettingsSection[] = ['menu', 'profile', 'privacy', 'security', 'devices', 'appearance', 'language', 'plugins', 'about'];
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const LINK_RE = /^[A-Za-z0-9_-]{16,4000}$/;
const GID_RE = /^[A-Za-z0-9_-]{8,48}$/;
const UID_RE = /^[A-Z2-7]{58}$/;

function addRoute(arg: string | undefined): Route {
  if (!arg) return { name: 'add' };
  const cleaned = arg.toUpperCase().replace(/-/g, '');
  const id = UID_RE.test(cleaned) ? cleaned.match(/.{1,5}/g)!.join('-') : null;
  return id ? { name: 'add', id } : { name: 'add' };
}

export function parseHash(hash: string): Route {
  const legacy = /^#\/?add=([A-Za-z0-9_-]+)\/?$/.exec(hash);
  if (legacy) return addRoute(legacy[1]);
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [head, arg, sub] = parts;
  switch (head) {
    case 'chat':
      return arg && ID_RE.test(arg) ? { name: 'chat', id: arg } : { name: 'chats' };
    case 'contact':
      return arg && ID_RE.test(arg) ? { name: 'contact', id: arg } : { name: 'chats' };
    case 'group':
      return arg && GID_RE.test(arg)
        ? { name: 'group', id: arg, ...(sub && GID_RE.test(sub) ? { channelId: sub } : {}) }
        : { name: 'chats' };
    case 'group-new':
      return { name: 'group-new' };
    case 'group-info':
      return arg && GID_RE.test(arg) ? { name: 'group-info', id: arg } : { name: 'chats' };
    case 'requests':
      return { name: 'requests' };
    case 'add':
      return addRoute(arg);
    case 'link':
      return arg && LINK_RE.test(arg) ? { name: 'link', payload: arg } : { name: 'chats' };
    case 'settings':
      return { name: 'settings', section: SECTIONS.includes(arg as SettingsSection) ? (arg as SettingsSection) : 'menu' };
    default:
      return { name: 'chats' };
  }
}

export function toHash(r: Route): string {
  switch (r.name) {
    case 'chats':
      return '#/';
    case 'chat':
      return `#/chat/${r.id}`;
    case 'contact':
      return `#/contact/${r.id}`;
    case 'group':
      return r.channelId ? `#/group/${r.id}/${r.channelId}` : `#/group/${r.id}`;
    case 'group-new':
      return '#/group-new';
    case 'group-info':
      return `#/group-info/${r.id}`;
    case 'requests':
      return '#/requests';
    case 'add':
      return r.id ? `#/add/${r.id}` : '#/add';
    case 'link':
      return `#/link/${r.payload}`;
    case 'settings':
      return r.section === 'menu' ? '#/settings' : `#/settings/${r.section}`;
  }
}
