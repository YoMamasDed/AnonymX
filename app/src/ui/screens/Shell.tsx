import { Logo } from '../components';
import { ChatList } from './ChatList';
import { ChatView } from './ChatView';
import { GroupCreate } from './GroupCreate';
import { GroupInfo } from './GroupInfo';
import { GroupView } from './GroupView';
import { route, t, type Route } from '../state';
import { AddContact } from './AddContact';
import { ContactInfo } from './ContactInfo';
import { Requests } from './Requests';
import { Settings } from './Settings';

function Placeholder() {
  return (
    <div class="placeholder">
      <div class="stack" style={{ alignItems: 'center', gap: '10px' }}>
        <Logo size={56} />
        <p>{t('nav.pickConversation')}</p>
      </div>
    </div>
  );
}

function Content({ r }: { r: Route }) {
  switch (r.name) {
    case 'chats':
      return <Placeholder />;
    case 'chat':
      return <ChatView key={r.id} id={r.id} />;
    case 'contact':
      return <ContactInfo key={r.id} id={r.id} />;
    case 'group':
      return <GroupView key={r.id} id={r.id} channelId={r.channelId} />;
    case 'group-new':
      return <GroupCreate />;
    case 'group-info':
      return <GroupInfo key={r.id} id={r.id} />;
    case 'requests':
      return <Requests />;
    case 'add':
      return <AddContact />;
    case 'settings':
      return <Settings section={r.section} />;
  }
}

/** Due pannelli sul PC; uno alla volta sul telefono (elenco oppure contenuto). */
export function Shell() {
  const r = route.value;
  return (
    <div class={`shell ${r.name === 'chats' ? 'show-list' : 'show-main'}`}>
      {/* Fuori dal pannello laterale: sul telefono l'elenco può essere nascosto e la pagina deve avere comunque un titolo. */}
      <header class="sr-only">
        <h1>AnonymX</h1>
      </header>
      <aside class="sidebar">
        <ChatList />
      </aside>
      <main class="main">
        <Content r={r} />
      </main>
    </div>
  );
}
