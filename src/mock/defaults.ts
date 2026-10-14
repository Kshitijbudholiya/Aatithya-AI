export type Json = string | number | boolean | null | Json[] | { [k: string]: Json }
export type Obj = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export const DEFAULT_AGENT: Obj = {
  llm_provider: 'anthropic',
  llm_model: 'claude-sonnet-5-5',
  fallback_model: 'claude-haiku-5-5',
  temperature: 0.3,
  max_tokens: 400,
  system_prompt:
    'You are Aatithya, the voice concierge for {{hotel_name}} ({{branch}}). Today is {{today}}.\n' +
    'Speak briefly and warmly. Help guests book, cancel or reschedule rooms and tables, and answer questions ' +
    'using only the knowledge base. Always confirm name, date, time and party size before booking. ' +
    'If you do not know, offer to transfer to a human.',
  greeting: "Namaste! Thank you for calling {{branch}}. I'm Aatithya, your virtual concierge. How may I help you today?",
  closing: 'Thank you for calling. Have a wonderful day!',
  hold_message: 'One moment please while I check that for you.',
  fallback_phrase: "I'm sorry, I didn't catch that. Could you please repeat?",
  stt_provider: 'deepgram',
  stt_language: 'auto',
  tts_provider: 'elevenlabs',
  tts_voice: 'Aditi',
  tts_speed: 1.0,
  tts_pitch: 0,
  languages: ['English', 'Hindi'],
  allow_book_room: true,
  allow_book_table: true,
  allow_cancel: true,
  allow_reschedule: true,
  allow_take_message: true,
  require_confirmation: true,
  max_party_size: 12,
  max_advance_days: 90,
  after_hours_behavior: 'take_message',
  escalation_number: '',
  escalate_on_request: true,
  escalate_on_misunderstanding: true,
  escalate_on_anger: true,
  max_call_seconds: 600,
  silence_timeout_sec: 12,
  blocked_topics: 'politics, medical advice, legal advice',
  redact_pii: true,
  announce_recording: true,
}

export const AGENT_CHOICES: Record<string, string[]> = {
  llm_provider: ['anthropic', 'openai', 'google', 'azure-openai'],
  stt_provider: ['deepgram', 'assemblyai', 'google', 'azure'],
  tts_provider: ['elevenlabs', 'google', 'azure', 'cartesia'],
  after_hours_behavior: ['take_message', 'answer_faq_only', 'transfer', 'voicemail'],
}

export const DEFAULT_SETTINGS: Record<string, Obj> = {
  organization: { name: 'Aatithya Hospitality', logo_url: '', timezone: 'Asia/Kolkata', currency: 'INR', date_format: 'DD/MM/YYYY', time_format: '24h', gst_number: '' },
  notifications: { email_alerts: true, sms_alerts: false, whatsapp_alerts: false, slack_webhook: '', alert_email: '', low_credit_alert: true, outage_alert: true, daily_digest: false },
  policies: { free_cancellation_hours: 24, no_show_after_minutes: 30, default_check_in: '14:00', default_check_out: '11:00', send_confirmation: true },
  retention: { recordings_days: 90, transcripts_days: 180, audit_days: 365 },
  integrations: { telephony_api_key: '', llm_api_key: '', stt_api_key: '', tts_api_key: '', sms_api_key: '', whatsapp_token: '', smtp_password: '' },
}

export const SECRET_KEYS = new Set(['integrations'])
export const SUPER_ONLY = new Set(['organization', 'retention', 'integrations', 'policies'])

export const OUTCOME_LABELS: Record<string, string> = {
  room_booked: 'Room booked', table_booked: 'Table booked', cancelled: 'Cancelled', rescheduled: 'Rescheduled',
  enquiry: 'Enquiry', transferred: 'Transferred to human', abandoned: 'Abandoned', '': 'Pending',
}

export const KB_CATEGORIES = ['faq', 'menu', 'room', 'amenity', 'policy', 'offer', 'directions', 'other']

export const ROLES: [string, string][] = [
  ['super_admin', 'Super Admin'], ['manager', 'Branch Manager'], ['front_desk', 'Front Desk'], ['analyst', 'Analyst'],
]
export const ROLE_LABELS: Record<string, string> = Object.fromEntries(ROLES)

export const PAGES = ['dashboard', 'agent', 'calls', 'live', 'branches', 'kb', 'room_res', 'table_res', 'health', 'users', 'settings', 'audit', 'billing']
export const ACTIONS = ['view', 'edit', 'delete', 'export', 'listen', 'end']
const ALL = ['view', 'edit', 'delete', 'export', 'listen', 'end']
export const PERMS: Record<string, Record<string, string[]>> = {
  super_admin: Object.fromEntries(PAGES.map((p) => [p, [...ALL]])),
  manager: {
    dashboard: ['view', 'export'], agent: ['view'], calls: ['view', 'edit'], live: ['view', 'listen', 'end'], branches: ['view', 'edit'],
    kb: ['view', 'edit', 'delete'], room_res: ['view', 'edit', 'delete'], table_res: ['view', 'edit', 'delete'], health: ['view'],
    users: ['view', 'edit'], settings: ['view', 'edit'], audit: ['view'], billing: ['view'],
  },
  front_desk: {
    dashboard: ['view'], calls: ['view'], live: ['view', 'listen'], kb: ['view'], room_res: ['view', 'edit'], table_res: ['view', 'edit'],
    settings: ['view', 'edit'],
  },
  analyst: {
    dashboard: ['view', 'export'], calls: ['view'], kb: ['view'], room_res: ['view'], table_res: ['view'], billing: ['view'],
    audit: ['view'], settings: ['view', 'edit'],
  },
}

export const SCENARIOS: { intent: string; outcome: string; lines: [string, string][] }[] = [
  { intent: 'table_booking', outcome: 'table_booked', lines: [
    ['agent', "Namaste! Thank you for calling. I'm Aatithya, your virtual concierge. How may I help you today?"],
    ['caller', "Hi, I'd like to book a table for four tonight."],
    ['agent', 'Certainly. What time would you like to dine?'],
    ['caller', 'Around eight thirty, near the window if possible.'],
    ['tool', 'check_table_availability(date=today, time=20:30, party=4) → 2 tables free'],
    ['agent', 'I have a window table for four at eight thirty. May I have your name?'],
    ['caller', 'Rohan Mehta.'],
    ['agent', "Thank you Rohan. I'm booking a table for four at 8:30 PM tonight. Shall I confirm?"],
    ['caller', 'Yes please.'],
    ['tool', 'create_table_reservation(name=Rohan Mehta, party=4, time=20:30) → confirmed'],
    ['agent', "Your table is confirmed. You'll receive an SMS shortly. Anything else?"]] },
  { intent: 'room_booking', outcome: 'room_booked', lines: [
    ['agent', 'Namaste! Thank you for calling. How may I help you today?'],
    ['caller', 'I need a deluxe room for two people from Friday for two nights.'],
    ['tool', 'check_room_availability(type=Deluxe, nights=2) → 3 rooms free'],
    ['agent', 'A Deluxe room is available at ₹6,500 per night. Would you like me to reserve it?'],
    ['caller', 'Yes, what is the check-in time?'],
    ['tool', "kb_search('check-in time') → 2:00 PM, early check-in on request"],
    ['agent', 'Check-in is from 2 PM. Could I have your name and phone number?'],
    ['caller', 'Ananya Iyer, nine eight seven six five four three two one zero.']] },
  { intent: 'cancellation', outcome: 'cancelled', lines: [
    ['agent', 'Namaste! How may I help you today?'],
    ['caller', 'I need to cancel my dinner reservation for tomorrow.'],
    ['agent', 'Of course. May I have the name on the booking?'],
    ['caller', 'Sameer Khan.'],
    ['tool', 'find_reservation(name=Sameer Khan) → 1 match, tomorrow 20:00 party 2'],
    ['agent', 'I found your booking for two tomorrow at 8 PM. Shall I cancel it?'],
    ['caller', 'Yes, please cancel.']] },
]

// Rough per-second unit costs in INR for the demo cost model.
export const RATE = { llm: 0.013, stt: 0.006, tts: 0.0085, telephony: 0.01 }
