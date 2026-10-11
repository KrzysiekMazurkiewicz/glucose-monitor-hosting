import { useMemo, useState } from 'react';
import { Share, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useQuery } from '@tanstack/react-query';
import { Share2, Smartphone } from 'lucide-react-native';
import { api, ApiError } from '@/api/client';
import type { PairingCodeDto } from '@/api/dto';
import { usePeople, useRecipients } from '@/data/hooks';
import type { Recipient } from '@/domain/people';
import { useFormat } from '@/i18n/format';
import { useSession } from '@/state/session';
import { BottomSheet, Screen, ScreenTitle, TopBar } from '@/ui/layout';
import { Button, Card, Chip, Notice, Txt } from '@/ui/primitives';
import { useTheme } from '@/ui/theme';

const SAMPLE_CODE = 'K7XR-48PD-Q2';

/**
 * E11 Odbiorcy i telefony: kto dostaje alarmy i na jakim telefonie; kod do połączenia telefonu opiekuna (B8). Z serwerem kod tworzy
 * POST /v1/me/alerts/recipients/{id}/app-pairing (ważny godzinę, działa raz; opiekun wpisuje go w „Mam kod od rodziny”), a telefony osób to GET /v1/me/devices.
 * Kod QR dojdzie razem ze skanerem w aplikacji – na razie kod do przepisania albo wysłania.
 */
export default function Recipients() {
  const t = useTheme();
  const { t: tr } = useFormat();
  const people = usePeople().data ?? [];
  const recipients = useRecipients();
  const live = useSession().source === 'live';
  const [sheetFor, setSheetFor] = useState<Recipient | null>(null);
  return (
    <Screen>
      <TopBar title={tr('more.title')} fallback="/more" />
      <ScreenTitle sub={tr('recipients.lead')}>{tr('recipients.title')}</ScreenTitle>
      {(recipients.data ?? []).map((r) => (
        <Card key={r.id} style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: t.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
              <Txt size={16} weight="extrabold" color={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'}>
                {r.name.slice(0, 1)}
              </Txt>
            </View>
            <View style={{ flex: 1 }}>
              <Txt size={16} weight="extrabold">
                {r.isOwner ? tr('recipients.you', { name: r.name }) : r.name}
              </Txt>
              {r.role ? (
                <Txt size={13} color={t.muted}>
                  {r.role}
                </Txt>
              ) : null}
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {r.appDevice ? <Chip label={tr('recipients.app', { device: r.appDevice })} bg={t.primarySoft} fg={t.scheme === 'dark' ? t.textSoft : '#0a5a4f'} /> : null}
            {r.sms ? <Chip label={tr('recipients.sms')} bg={t.surface2} fg={t.textSoft} /> : null}
            {r.email ? <Chip label={tr('recipients.email')} bg={t.surface2} fg={t.textSoft} /> : null}
            {!r.appDevice && !r.isOwner ? <Chip label={tr('recipients.noApp')} bg={t.warningSoft} fg={t.warning} /> : null}
          </View>
          {!r.isOwner && (live || !r.appDevice) ? (
            <Button
              label={r.appDevice ? tr('recipients.addAnother') : tr('recipients.addPhone')}
              variant="secondary"
              size="md"
              icon={<Smartphone size={18} color={t.primary} />}
              onPress={() => setSheetFor(r)}
            />
          ) : null}
        </Card>
      ))}
      <Txt size={13} color={t.muted} style={{ marginHorizontal: 4 }}>
        {tr('recipients.webNote')}
      </Txt>

      <BottomSheet
        visible={!!sheetFor}
        onClose={() => {
          setSheetFor(null);
          // the phone may have connected while the code was open
          recipients.refetch();
        }}
        title={tr('recipients.sheetTitle', { name: sheetFor?.name ?? '' })}
      >
        {sheetFor ? (
          live ? (
            <LiveCode recipient={sheetFor} people={people.map((p) => p.name)} />
          ) : (
            <SampleCode people={people.map((p) => p.name)} />
          )
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

/** kod z serwera dla tej osoby: tworzony przy otwarciu arkusza i „Nowy kod” (nowy zastępuje poprzedni na serwerze), do przepisania na telefonie opiekuna albo wysłania */
function LiveCode({ recipient, people }: { recipient: Recipient; people: string[] }) {
  const t = useTheme();
  const { t: tr, time } = useFormat();
  const [round, setRound] = useState(0);
  const q = useQuery({
    queryKey: ['live', 'pair-code', recipient.id, round],
    queryFn: () => api<PairingCodeDto>('POST', `/v1/me/alerts/recipients/${encodeURIComponent(recipient.id)}/app-pairing`),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const code = q.data;
  const c = q.error instanceof ApiError ? q.error.code : q.error ? 'error' : null;
  const error = c === 'caregiver_phone_limit' ? tr('recipients.limit') : c ? tr('recipients.codeError', { code: c }) : null;
  return (
    <>
      <View style={{ gap: 4 }}>
        <Txt size={13} weight="bold" color={t.muted}>
          {tr('recipients.code')}
        </Txt>
        <Txt size={28} weight="extrabold" style={{ letterSpacing: 2 }} selectable>
          {code?.code ?? (q.isFetching ? '…' : '—')}
        </Txt>
        {code ? (
          <Txt size={14} color={t.muted}>
            {tr('recipients.validUntil', { time: time(Date.parse(code.expiresAt)) })}
          </Txt>
        ) : null}
      </View>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Txt size={15}>{`1. ${tr('recipients.step1')}\n2. ${tr('recipients.step2')}\n3. ${tr('recipients.step3Live')}`}</Txt>
      <Txt size={14} color={t.muted}>
        {tr('recipients.scope', { persons: people.join(', ') })}
      </Txt>
      <Button
        label={tr('recipients.shareCode')}
        icon={<Share2 size={18} color={t.onPrimary} />}
        disabled={!code}
        onPress={() => (code ? void Share.share({ message: tr('recipients.shareText', { code: code.code }) }) : undefined)}
      />
      <Button label={tr('recipients.newCode')} variant="ghost" size="md" disabled={q.isFetching} onPress={() => setRound((r) => r + 1)} />
    </>
  );
}

/** wersja pokazowa: przykładowy kod i wzór QR */
function SampleCode({ people }: { people: string[] }) {
  const t = useTheme();
  const { t: tr } = useFormat();
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 16, alignItems: 'center' }}>
        <QrSample size={148} label={tr('recipients.qrLabel')} />
        <View style={{ flex: 1 }}>
          <Txt size={13} weight="bold" color={t.muted}>
            {tr('recipients.code')}
          </Txt>
          <Txt size={22} weight="extrabold" style={{ letterSpacing: 1 }} selectable>
            {SAMPLE_CODE}
          </Txt>
          <Txt size={14} color={t.muted}>
            {tr('recipients.valid')}
          </Txt>
        </View>
      </View>
      <Txt size={15}>{`1. ${tr('recipients.step1')}\n2. ${tr('recipients.step2')}\n3. ${tr('recipients.step3')}`}</Txt>
      <Txt size={14} color={t.muted}>
        {tr('recipients.scope', { persons: people.join(', ') })}
      </Txt>
      <Button
        label={tr('recipients.share')}
        icon={<Share2 size={18} color={t.onPrimary} />}
        onPress={() => void Share.share({ message: tr('recipients.shareText', { code: SAMPLE_CODE }) })}
      />
    </>
  );
}

/** sample QR-like pattern; A7 draws the real pairing QR (https://app.glucarehub.com/app/pair#t=…) */
function QrSample({ size, label }: { size: number; label: string }) {
  const d = useMemo(() => {
    const n = 21;
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const finder = (r: number, c: number) => {
      for (const [r0, c0] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
        if (r >= r0 && r < r0 + 7 && c >= c0 && c < c0 + 7) {
          const rr = r - r0;
          const cc = c - c0;
          return rr === 0 || rr === 6 || cc === 0 || cc === 6 || (rr >= 2 && rr <= 4 && cc >= 2 && cc <= 4) ? 1 : 0;
        }
      }
      return -1;
    };
    let path = '';
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        const f = finder(r, c);
        const near = (r < 8 && c < 8) || (r < 8 && c > n - 9) || (r > n - 9 && c < 8);
        const on = f >= 0 ? f === 1 : near ? false : rnd() < 0.48;
        if (on) path += `M${c} ${r}h1v1h-1z`;
      }
    }
    return path;
  }, []);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ padding: 8, backgroundColor: '#ffffff', borderRadius: 12 }}>
      <Svg width={size - 16} height={size - 16} viewBox="0 0 21 21">
        <Rect x={0} y={0} width={21} height={21} fill="#ffffff" />
        <Path d={d} fill="#14201e" />
      </Svg>
    </View>
  );
}
