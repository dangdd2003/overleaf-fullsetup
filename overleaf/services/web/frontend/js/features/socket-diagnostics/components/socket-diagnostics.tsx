import React, { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { ConnectionStatus } from './types'
import { useSocketManager } from './use-socket-manager'
import {
  ActionButton,
  ConnectionBadge,
  DiagnosticItem,
  ErrorAlert,
} from './diagnostic-component'
import { Col, Container, Row } from 'react-bootstrap'
import MaterialIcon from '@/shared/components/material-icon'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'

type NetworkInformation = {
  downlink: number
  effectiveType: string
  rtt: number
  saveData: boolean
  type: string
}

const navigatorInfo = (t: TFunction): string[] => {
  if (!('connection' in navigator)) {
    return [t('socket_network_info_not_supported')]
  }

  const connection = navigator.connection as NetworkInformation
  // Only on secure pages
  const memory = 'deviceMemory' in navigator ? navigator.deviceMemory : null

  return [
    t('socket_downlink', { speed: connection.downlink }),
    t('socket_effective_type', { type: connection.effectiveType }),
    t('socket_round_trip_time', { time: connection.rtt }),
    t('socket_data_saver', { state: connection.saveData ? t('on') : t('off') }),
    t('socket_platform', { platform: navigator.platform }),
    ...(memory ? [t('socket_device_memory', { memory })] : []),
    t('socket_cpu_cores', { cores: navigator.hardwareConcurrency }),
  ]
}

const useCurrentTime = () => {
  const [, setTime] = React.useState(new Date())
  useEffect(() => {
    const interval = setInterval(() => setTime(new Date()), 1000)
    return () => clearInterval(interval)
  }, [])
}

type DiagnosticProps = {
  icon: string
  label: string
  text: string[]
  type?: 'success' | 'danger'
}

export const SocketDiagnostics = () => {
  const { t } = useTranslation()
  const {
    socketState,
    debugInfo,
    disconnectSocket,
    forceReconnect,
    socket,
    autoping,
    setAutoping,
  } = useSocketManager()
  useCurrentTime()

  const now = new Date()

  const getConnectionState = (): ConnectionStatus => {
    if (socketState.connected) return 'connected'
    if (socketState.connecting) return 'connecting'
    return 'disconnected'
  }

  const lastReceivedS = debugInfo.lastReceived
    ? Math.round((now.getTime() - debugInfo.lastReceived) / 1000)
    : null

  const isLate =
    !!debugInfo.unansweredSince &&
    now.getTime() - debugInfo.unansweredSince >= 3000

  const diagnosticProps: DiagnosticProps[] = [
    {
      icon: 'network_ping',
      label: t('socket_ping_count'),
      text: [
        `${debugInfo.received} / ${debugInfo.sent}`,
        lastReceivedS !== null
          ? t('socket_last_received', { seconds: lastReceivedS })
          : null,
      ].filter(Boolean) as string[],
      type: isLate === null ? undefined : isLate ? 'danger' : 'success',
    },
    {
      icon: 'schedule',
      label: t('socket_latency'),
      text: [
        debugInfo.latency
          ? `${debugInfo.latency} ms\n${t('socket_max_latency', { latency: debugInfo.maxLatency })}`
          : '-',
      ],
      type: debugInfo.latency && debugInfo.latency < 450 ? 'success' : 'danger',
    },
    {
      icon: 'difference',
      label: t('socket_clock_delta'),
      text: [
        debugInfo.clockDelta === null
          ? '-'
          : `${Math.round(debugInfo.clockDelta / 1000)}s`,
      ],
      type:
        debugInfo.clockDelta !== null && Math.abs(debugInfo.clockDelta) < 1500
          ? 'success'
          : 'danger',
    },
    {
      icon: 'signal_cellular_alt',
      label: t('connector_online'),
      text: [
        debugInfo.onLine === null
          ? '-'
          : debugInfo.onLine
            ? t('socket_yes')
            : t('socket_no'),
      ],
      type: debugInfo.onLine ? 'success' : 'danger',
    },
    {
      icon: 'schedule',
      label: t('socket_current_time'),
      text: [now.toUTCString()],
    },
    {
      icon: 'hourglass',
      label: t('socket_connection_time'),
      text: [
        debugInfo.client?.connectedAt
          ? `${new Date(debugInfo.client.connectedAt).toUTCString()} (${Math.round(
              (Date.now() - debugInfo.client.connectedAt) / 1000
            )}s)`
          : '-',
      ],
    },
    {
      icon: 'local_shipping',
      label: t('socket_transport'),
      text: [socket?.socket.transport?.name ?? '-'],
    },
    {
      icon: 'badge',
      label: t('socket_client_public_id'),
      text: [debugInfo.client?.publicId ?? '-'],
    },
    {
      icon: 'pin',
      label: t('ip_address'),
      text: [debugInfo.client?.remoteIp ?? '-'],
    },
    {
      icon: 'web',
      label: t('socket_user_agent'),
      text: [debugInfo.client?.userAgent ?? '-'],
    },
    {
      icon: 'directions_boat',
      label: t('socket_navigator_info'),
      text: navigatorInfo(t),
    },
  ]

  const diagnosticItems = diagnosticProps.map(item => (
    <DiagnosticItem
      key={item.label}
      icon={item.icon}
      label={item.label}
      value={item.text.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
      type={item.type}
    />
  ))
  const cutAtIndex = 7
  const leftItems = diagnosticItems.slice(0, cutAtIndex)
  const rightItems = diagnosticItems.slice(cutAtIndex)

  return (
    <Container>
      <h1>{t('socket_diagnostics')}</h1>
      <ConnectionBadge state={getConnectionState()} />
      <div className="d-flex flex-wrap gap-4 mt-3 align-items-center">
        <ActionButton
          label={t('connector_reconnect')}
          icon="refresh"
          onClick={forceReconnect}
        />
        <ActionButton
          label={t('disconnect')}
          icon="close"
          onClick={disconnectSocket}
          disabled={!socketState.connected}
        />
        <OLFormCheckbox
          label={t('socket_auto_ping')}
          id="autoping"
          checked={autoping}
          onChange={e => setAutoping(e.target.checked)}
        />
      </div>

      {socketState.lastError && <ErrorAlert message={socketState.lastError} />}

      <div className="card p-4 mt-3">
        <div className="d-flex flex-wrap gap-4 row-gap-1 justify-content-between align-items-center">
          <h3 className="text-lg">
            <MaterialIcon type="speed" /> {t('socket_connection_stats')}
          </h3>
          <div className="ms-auto">
            <CopyToClipboard
              content={diagnosticProps
                .map(item => [`${item.label}:`, ...item.text].join('\n'))
                .join('\n\n')}
              tooltipId="copy-debug-info"
              kind="text"
            />
          </div>
        </div>
        <Row>
          <Col md={6}>{leftItems}</Col>
          <Col md={6}>{rightItems}</Col>
        </Row>
      </div>
    </Container>
  )
}
