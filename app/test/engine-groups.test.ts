import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GROUP_LIMITS } from '../src/domain/groups';
import { befriend, makePeer, restartPeer, type Peer, type PeerOptions } from './support/peers';
import { startRealServer, waitUntil, type RunningServer } from './support/server';

let server: RunningServer;
const peers: Peer[] = [];

beforeEach(async () => {
  server = await startRealServer();
});

afterEach(async () => {
  for (const p of peers.splice(0)) p.m.stop();
  await server.stop();
});

const mk = async (name: string, options?: PeerOptions): Promise<Peer> => {
  const p = await makePeer(server, name, options);
  peers.push(p);
  return p;
};

const restart = async (p: Peer, options?: PeerOptions): Promise<Peer> => {
  const r = await restartPeer(server, p, options);
  peers.push(r);
  return r;
};

async function trio(): Promise<{ alice: Peer; bob: Peer; carla: Peer }> {
  const alice = await mk('Alice');
  const bob = await mk('Bob');
  const carla = await mk('Carla');
  await befriend(alice, bob);
  await befriend(alice, carla);
  await befriend(bob, carla);
  return { alice, bob, carla };
}

describe('gruppi cifrati end-to-end', () => {
  it('creazione, canali multipli, messaggi, risposte, reazioni, modifica, pin e moderazione', async () => {
    const { alice, bob, carla } = await trio();

    const g = await alice.m.createGroup({
      name: 'Team Segreto',
      description: 'Progetto speciale',
      icon: '🚀',
      color: '#8b5cf6',
      memberIds: [bob.m.fingerprint, carla.m.fingerprint],
    });
    expect(g.channels.map((c) => c.name)).toEqual(['generale', 'annunci']);
    expect(g.members).toHaveLength(3);

    await waitUntil(() => bob.m.getGroup(g.id)?.name === 'Team Segreto', 'Bob riceve il gruppo');
    await waitUntil(() => carla.m.getGroup(g.id)?.name === 'Team Segreto', 'Carla riceve il gruppo');

    await alice.m.setGroupMemberRole(g.id, bob.m.fingerprint, 'mod', 'Tech');
    await waitUntil(
      () => bob.m.getGroup(g.id)?.members.find((m) => m.id === bob.m.fingerprint)?.role === 'mod',
      'Bob diventa mod',
    );

    const genId = g.defaultChannelId;
    const m1 = await alice.m.sendGroupMessage(g.id, genId, 'Benvenuti @Bob e @Carla!');
    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, genId)).some((m) => m.id === m1.id),
      'Bob riceve m1',
    );

    const m2 = await bob.m.sendGroupMessage(g.id, genId, 'Grazie Alice!', m1.id);
    await bob.m.toggleGroupReaction(g.id, genId, m1.id, '🔥');
    await waitUntil(
      async () => {
        const list = await carla.m.getGroupMessages(g.id, genId);
        const target = list.find((m) => m.id === m1.id);
        const reply = list.find((m) => m.id === m2.id);
        return Boolean(target?.reactions['🔥']?.includes(bob.m.fingerprint) && reply?.replyTo?.id === m1.id);
      },
      'Carla vede risposta e reazione',
    );

    await alice.m.editGroupMessage(g.id, genId, m1.id, 'Benvenuti tutti!');
    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, genId)).find((m) => m.id === m1.id)?.text === 'Benvenuti tutti!',
      'Bob vede la modifica',
    );

    await bob.m.toggleGroupPin(g.id, genId, m1.id);
    await waitUntil(
      () => alice.m.getGroup(g.id)?.channels.find((c) => c.id === genId)?.pinnedIds.includes(m1.id) === true,
      'Alice vede il pin',
    );

    const m3 = await carla.m.sendGroupMessage(g.id, genId, 'Messaggio da rimuovere');
    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, genId)).some((m) => m.id === m3.id),
      'Bob riceve m3',
    );
    await bob.m.deleteGroupMessage(g.id, genId, m3.id);
    await waitUntil(
      async () => (await alice.m.getGroupMessages(g.id, genId)).find((m) => m.id === m3.id)?.deleted === true,
      'Alice vede m3 eliminato dal mod',
    );
  });

  it('sondaggi interattivi: voto, cambio voto, conteggio e chiusura', async () => {
    const { alice, bob, carla } = await trio();
    const g = await alice.m.createGroup({
      name: 'Sondaggi',
      memberIds: [bob.m.fingerprint, carla.m.fingerprint],
    });
    await waitUntil(() => Boolean(bob.m.getGroup(g.id)) && Boolean(carla.m.getGroup(g.id)), 'sync');

    const pollMsg = await alice.m.sendGroupPoll(g.id, g.defaultChannelId, {
      question: 'Dove andiamo a cena?',
      options: ['Pizza', 'Sushi', 'Burger'],
      multiple: false,
      anonymous: false,
    });

    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, g.defaultChannelId)).some((m) => m.id === pollMsg.id),
      'Bob vede sondaggio',
    );

    await bob.m.voteGroupPoll(g.id, g.defaultChannelId, pollMsg.id, ['o1']);
    await carla.m.voteGroupPoll(g.id, g.defaultChannelId, pollMsg.id, ['o2']);
    await waitUntil(
      async () => {
        const m = (await alice.m.getGroupMessages(g.id, g.defaultChannelId)).find((x) => x.id === pollMsg.id);
        return (
          m?.poll?.options[0]?.votes.includes(bob.m.fingerprint) === true &&
          m?.poll?.options[1]?.votes.includes(carla.m.fingerprint) === true
        );
      },
      'Alice vede i voti di Bob e Carla',
    );

    await alice.m.closeGroupPoll(g.id, g.defaultChannelId, pollMsg.id);
    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, g.defaultChannelId)).find((x) => x.id === pollMsg.id)?.poll?.closed === true,
      'Bob vede sondaggio chiuso',
    );
  });

  it('permessi canale annunci, creazione nuovo canale, uscita e persistenza al riavvio', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await befriend(alice, bob);

    const g = await alice.m.createGroup({
      name: 'Community',
      memberIds: [bob.m.fingerprint],
    });
    await waitUntil(() => Boolean(bob.m.getGroup(g.id)), 'Bob sincronizzato');

    const annId = g.channels.find((c) => c.kind === 'announcements')!.id;
    await expect(bob.m.sendGroupMessage(g.id, annId, 'Provo a scrivere')).rejects.toThrow(/admin/i);
    const annMsg = await alice.m.sendGroupMessage(g.id, annId, 'Nuova release!');
    await waitUntil(
      async () => (await bob.m.getGroupMessages(g.id, annId)).some((m) => m.id === annMsg.id),
      'Bob riceve annuncio',
    );

    const devCh = await alice.m.createGroupChannel(g.id, { name: 'Dev Room', topic: 'Codice', kind: 'forum' });
    expect(devCh.name).toBe('dev-room');
    await waitUntil(
      () => bob.m.getGroup(g.id)?.channels.some((c) => c.name === 'dev-room') === true,
      'Bob vede il nuovo canale',
    );

    const alice2 = await restart(alice);
    expect(alice2.m.getGroup(g.id)?.channels).toHaveLength(3);
    expect((await alice2.m.getGroupMessages(g.id, annId)).some((m) => m.id === annMsg.id)).toBe(true);

    await bob.m.leaveGroup(g.id);
    expect(bob.m.getGroup(g.id)).toBeUndefined();
    await waitUntil(
      () => alice2.m.getGroup(g.id)?.members.every((m) => m.id !== bob.m.fingerprint) === true,
      'Alice vede che Bob è uscito',
    );
  });

  it('icona come immagine: creazione, sincronizzazione, aggiornamento, rimozione e rifiuto formati non validi', async () => {
    const alice = await mk('Alice');
    const bob = await mk('Bob');
    await befriend(alice, bob);

    const pngA = fakePng(120, 'a');
    const jpgB = fakeJpeg(200, 'b');

    await expect(
      alice.m.createGroup({
        name: 'Gif',
        pic: { mime: 'image/gif', data: fakeGif() },
        memberIds: [bob.m.fingerprint],
      }),
    ).rejects.toThrow(/formato/i);

    await expect(
      alice.m.createGroup({
        name: 'Falso',
        pic: { mime: 'image/png', data: jpgB },
        memberIds: [bob.m.fingerprint],
      }),
    ).rejects.toThrow(/formato/i);

    await expect(
      alice.m.createGroup({
        name: 'Enorme',
        pic: { mime: 'image/png', data: fakePng(GROUP_LIMITS.maxPicBytes + 1, 'x') },
        memberIds: [bob.m.fingerprint],
      }),
    ).rejects.toThrow(/grande/i);

    const g = await alice.m.createGroup({
      name: 'Con immagine',
      pic: { mime: 'image/png', data: pngA },
      memberIds: [bob.m.fingerprint],
    });
    expect(g.hasPic).toBe(true);
    expect(await alice.m.getGroupImage(g.id)).toEqual({ mime: 'image/png', data: pngA });

    await waitUntil(async () => {
      const bg = bob.m.getGroup(g.id);
      if (!bg?.hasPic) return false;
      const img = await bob.m.getGroupImage(g.id);
      return img?.mime === 'image/png' && img.data.length === pngA.length && img.data.every((v, i) => v === pngA[i]);
    }, 'Bob riceve il gruppo con immagine');

    await alice.m.updateGroup(g.id, { pic: { mime: 'image/jpeg', data: jpgB } });
    await waitUntil(async () => {
      const img = await bob.m.getGroupImage(g.id);
      return img?.mime === 'image/jpeg' && img.data.length === jpgB.length && img.data[0] === 0xff;
    }, 'Bob riceve la nuova immagine');

    await alice.m.updateGroup(g.id, { name: 'Solo nome' });
    await waitUntil(() => bob.m.getGroup(g.id)?.name === 'Solo nome', 'Bob riceve il nome');
    expect(bob.m.getGroup(g.id)?.hasPic).toBe(true);
    expect((await bob.m.getGroupImage(g.id))?.mime).toBe('image/jpeg');

    await alice.m.updateGroup(g.id, { pic: null });
    await waitUntil(() => bob.m.getGroup(g.id)?.hasPic === false, 'Bob vede rimossa l’immagine');
    expect(await bob.m.getGroupImage(g.id)).toBeUndefined();
    expect(await alice.m.getGroupImage(g.id)).toBeUndefined();
  });
});

function fakePng(total: number, fill: string): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(Math.max(total, 16));
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  for (let i = 12; i < b.length; i++) b[i] = fill.charCodeAt(0) & 0xff;
  return b;
}

function fakeJpeg(total: number, fill: string): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(Math.max(total, 16));
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  for (let i = 4; i < b.length; i++) b[i] = fill.charCodeAt(0) & 0xff;
  return b;
}

function fakeGif(): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(16);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
  return b;
}
