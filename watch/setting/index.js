import { CLOSED_KEY, closedPercent, CONFIG_ERROR_KEY, TOKEN_KEY, URL_KEY, normalizeAppToken, normalizeBackendUrl } from '../lib/config.js'

const actionLabel = {
  display: 'block',
  boxSizing: 'border-box',
  minHeight: '44px',
  padding: '12px 16px',
  borderRadius: '12px',
  backgroundColor: '#245449',
  color: '#ffffff',
  fontSize: '16px',
  fontWeight: '600',
  lineHeight: '22px',
  textAlign: 'center',
}

AppSettingsPage({
  save(storage, key, value, normalizer) {
    try {
      storage.setItem(key, normalizer(value))
      storage.setItem(CONFIG_ERROR_KEY, '')
    } catch (error) {
      storage.setItem(CONFIG_ERROR_KEY, error.message)
    }
  },
  build(props) {
    const storage = props.settingsStorage
    const url = storage.getItem(URL_KEY) || ''
    const tokenPresent = !!storage.getItem(TOKEN_KEY)
    const error = storage.getItem(CONFIG_ERROR_KEY) || ''
    const sections = [
      Section({
        title: 'Bridge address',
        description: 'Tap the button to enter your HTTPS address. Leave off /healthz.',
      }, [
        TextInput({
          labelStyle: actionLabel,
          label: url ? 'Edit bridge address' : 'Add bridge address',
          placeholder: 'https://garage.example.com',
          value: url,
          subStyle: { overflowWrap: 'anywhere' },
          onChange: (value) => this.save(storage, URL_KEY, value, normalizeBackendUrl),
        }),
      ]),
      Section({
        title: 'App token',
        description: tokenPresent ? 'Token saved.' : 'Use GARAGE_APP_TOKEN from backend/.env.',
      }, [
        TextInput({
          labelStyle: actionLabel,
          label: tokenPresent ? 'Replace token' : 'Add token',
          placeholder: 'Paste your app token',
          value: '',
          onChange: (value) => this.save(storage, TOKEN_KEY, value, normalizeAppToken),
        }),
      ]),
    ]
    const closed = closedPercent(storage.getItem(CLOSED_KEY))
    sections.push(Section({
      title: 'Door background',
      description: closed === null
        ? 'With the door fully closed, choose the percentage shown by Tuya.'
        : 'Saved closed position: ' + closed + '%.',
    }, [0, 100].map((percent) => Button({
      label: 'Closed at ' + percent + '%',
      onClick: () => {
        storage.setItem(CLOSED_KEY, String(percent))
        storage.setItem(CONFIG_ERROR_KEY, '')
      },
    }))))
    if (error) sections.push(Section({ title: 'Check your entry', description: error }))
    if (url && tokenPresent && !error) {
      sections.push(Section({ title: 'On your watch', description: 'Open Garage to read the motor status.' }))
    }
    if (tokenPresent) {
      sections.push(Section({}, [
        Button({
          label: 'Clear saved token',
          onClick: () => {
            storage.removeItem(TOKEN_KEY)
            storage.setItem(CONFIG_ERROR_KEY, '')
          },
        }),
      ]))
    }
    return View({}, sections)
  },
})
