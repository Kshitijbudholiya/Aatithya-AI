from django.db import models
from django.utils import timezone
from phonenumber_field.modelfields import PhoneNumberField

FLAGS = [
    ('c', 'Active'),
    ('d', 'Deleted'),
]

class BaseModel(models.Model):
    id = models.AutoField(primary_key=True)
    flags = models.CharField(max_length=1, choices=FLAGS, default='c')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


class Branch(BaseModel):
    KIND = [('hotel', 'Hotel'), ('restaurant', 'Restaurant'), ('both', 'Hotel + Restaurant')]
    STATUS = [('active', 'Active'), ('paused', 'Paused'), ('archived', 'Archived')]

    name = models.CharField(max_length=150)
    kind = models.CharField(max_length=20, choices=KIND, default='hotel')
    status = models.CharField(max_length=20, choices=STATUS, default='active')
    region = models.CharField(max_length=100, blank=True)
    city = models.CharField(max_length=100, blank=True)
    state = models.CharField(max_length=100, blank=True)
    address = models.TextField(blank=True)
    latitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    longitude = models.DecimalField(max_digits=9, decimal_places=6, null=True, blank=True)
    timezone = models.CharField(max_length=64, default='Asia/Kolkata')
    phone = PhoneNumberField(blank=True)
    contact_person = models.CharField(max_length=150, blank=True)
    opening_time = models.TimeField(null=True, blank=True)
    closing_time = models.TimeField(null=True, blank=True)
    languages = models.CharField(max_length=200, blank=True, help_text='Comma separated, e.g. en,hi')

    def __str__(self):
        return self.name


class InboundNumber(BaseModel):
    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='inbound_numbers')
    number = PhoneNumberField(unique=True)
    label = models.CharField(max_length=100, blank=True)
    provider = models.CharField(max_length=100, blank=True)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.number} -> {self.branch}"


class RoomType(BaseModel):
    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='room_types')
    name = models.CharField(max_length=100)
    rate = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    total_rooms = models.PositiveIntegerField(default=0)
    capacity = models.PositiveSmallIntegerField(default=2)
    description = models.TextField(blank=True)

    def __str__(self):
        return f"{self.name} ({self.branch})"


class Room(BaseModel):
    STATUS = [('available', 'Available'), ('occupied', 'Occupied'), ('maintenance', 'Maintenance')]

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='rooms')
    room_type = models.ForeignKey(RoomType, on_delete=models.PROTECT, related_name='rooms')
    number = models.CharField(max_length=20)
    floor = models.CharField(max_length=20, blank=True)
    status = models.CharField(max_length=20, choices=STATUS, default='available')

    def __str__(self):
        return f"{self.number} ({self.branch})"


class DiningTable(BaseModel):
    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='tables')
    name = models.CharField(max_length=50)
    seats = models.PositiveSmallIntegerField(default=2)
    zone = models.CharField(max_length=100, blank=True)
    is_active = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.name} ({self.branch})"


class Permission(BaseModel):
    MODULES = [
        ('dashboard', 'Dashboard'), ('agent', 'AI agent'), ('calls', 'Calls'), ('live', 'Live calls'),
        ('branches', 'Branches'), ('kb', 'Knowledge base'), ('room_res', 'Room reservations'),
        ('table_res', 'Table reservations'), ('health', 'Service health'), ('users', 'Users'),
        ('settings', 'Settings'), ('audit', 'Audit log'), ('billing', 'Billing'),
    ]
    ACTIONS = [
        ('view', 'View'), ('edit', 'Create / edit'), ('delete', 'Delete'),
        ('export', 'Export'), ('listen', 'Listen to live call'), ('end', 'End live call'),
    ]

    module = models.CharField(max_length=30, choices=MODULES)
    action = models.CharField(max_length=20, choices=ACTIONS)
    description = models.CharField(max_length=200, blank=True)

    class Meta:
        unique_together = [('module', 'action')]
        ordering = ['module', 'action']

    @property
    def code(self):
        return f"{self.module}.{self.action}"

    def __str__(self):
        return self.code


class Role(BaseModel):
    key = models.SlugField(unique=True, help_text='Stable identifier, e.g. super_admin')
    name = models.CharField(max_length=100)
    description = models.CharField(max_length=300, blank=True)
    permissions = models.ManyToManyField(Permission, blank=True, related_name='roles')
    all_branches = models.BooleanField(default=False, help_text='Can see every branch without being assigned to it')
    is_system = models.BooleanField(default=False)

    def __str__(self):
        return self.name


class User(BaseModel):
    firstName = models.CharField(max_length=100)
    lastName = models.CharField(max_length=100)
    email = models.EmailField(unique=True)
    phone = PhoneNumberField(unique=True, null=True, blank=True)
    role = models.ForeignKey(Role, on_delete=models.PROTECT, related_name='users',
                             limit_choices_to={'flags': 'c'})
    password = models.CharField(max_length=255)
    branches = models.ManyToManyField(Branch, blank=True, related_name='users')
    extra_permissions = models.ManyToManyField(Permission, blank=True, related_name='extra_users',
                                               help_text='Granted on top of the role')
    language = models.CharField(max_length=10, default='en')
    timezone = models.CharField(max_length=64, default='Asia/Kolkata')
    must_change_password = models.BooleanField(default=False)
    last_login = models.DateTimeField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    @property
    def all_branches(self):
        return self.role.all_branches

    def permission_codes(self):
        codes = {p.code for p in self.role.permissions.filter(flags='c')}
        codes |= {p.code for p in self.extra_permissions.filter(flags='c')}
        return codes

    def has_permission(self, module, action='view'):
        return f"{module}.{action}" in self.permission_codes()

    def permissions_map(self):
        out = {}
        for code in self.permission_codes():
            module, action = code.split('.', 1)
            out.setdefault(module, []).append(action)
        return {m: sorted(a) for m, a in out.items()}

    def __str__(self):
        return f"{self.firstName} {self.lastName} ({self.role})"


class Call(BaseModel):
    DIRECTION = [('inbound', 'Inbound'), ('outbound', 'Outbound')]
    STATUS = [
        ('completed', 'Completed'), ('missed', 'Missed'), ('failed', 'Failed'), ('transferred', 'Transferred'),
    ]
    OUTCOME = [
        ('room_booked', 'Room booked'), ('table_booked', 'Table booked'), ('enquiry', 'Enquiry answered'),
        ('cancelled', 'Cancelled'), ('escalated', 'Escalated to human'), ('abandoned', 'Abandoned'),
        ('other', 'Other'),
    ]

    branch = models.ForeignKey(Branch, on_delete=models.SET_NULL, null=True, blank=True, related_name='calls')
    caller_number = models.CharField(max_length=32, blank=True)
    caller_name = models.CharField(max_length=150, blank=True)
    direction = models.CharField(max_length=10, choices=DIRECTION, default='inbound')
    status = models.CharField(max_length=20, choices=STATUS, default='completed')
    outcome = models.CharField(max_length=20, choices=OUTCOME, blank=True)
    intent = models.CharField(max_length=100, blank=True)
    language = models.CharField(max_length=10, blank=True)
    started_at = models.DateTimeField()
    ended_at = models.DateTimeField(null=True, blank=True)
    duration_sec = models.PositiveIntegerField(default=0)
    ended_by = models.CharField(max_length=20, blank=True)
    end_reason = models.CharField(max_length=200, blank=True)
    sentiment = models.FloatField(default=0)
    avg_latency_ms = models.PositiveIntegerField(default=0)
    summary = models.TextField(blank=True)
    notes = models.TextField(blank=True)
    tags = models.CharField(max_length=200, blank=True)
    is_flagged = models.BooleanField(default=False)
    recording = models.FileField(upload_to='recordings/', null=True, blank=True)
    cost_llm = models.DecimalField(max_digits=10, decimal_places=4, default=0)
    cost_stt = models.DecimalField(max_digits=10, decimal_places=4, default=0)
    cost_tts = models.DecimalField(max_digits=10, decimal_places=4, default=0)
    cost_telephony = models.DecimalField(max_digits=10, decimal_places=4, default=0)

    class Meta:
        ordering = ['-started_at']

    @property
    def total_cost(self):
        return self.cost_llm + self.cost_stt + self.cost_tts + self.cost_telephony

    def __str__(self):
        return f"Call {self.id} {self.caller_number}"


class TranscriptLine(BaseModel):
    SPEAKER = [('agent', 'Agent'), ('caller', 'Caller'), ('tool', 'Tool')]

    call = models.ForeignKey(Call, on_delete=models.CASCADE, related_name='transcript')
    speaker = models.CharField(max_length=10, choices=SPEAKER)
    text = models.TextField()
    t = models.FloatField(default=0, help_text='Seconds from call start')

    class Meta:
        ordering = ['call', 't']

    def __str__(self):
        return f"{self.call_id} {self.speaker} @{self.t}s"


class LiveCall(BaseModel):
    DIRECTION = [('inbound', 'Inbound'), ('outbound', 'Outbound')]
    STATE = [
        ('ringing', 'Ringing'), ('active', 'Active'), ('on_hold', 'On hold'),
        ('transferring', 'Transferring'), ('ended', 'Ended'),
    ]

    branch = models.ForeignKey(Branch, on_delete=models.SET_NULL, null=True, blank=True, related_name='live_calls')
    provider_call_id = models.CharField(max_length=100, unique=True)
    caller_number = models.CharField(max_length=32, blank=True)
    caller_name = models.CharField(max_length=150, blank=True)
    direction = models.CharField(max_length=10, choices=DIRECTION, default='inbound')
    state = models.CharField(max_length=20, choices=STATE, default='ringing')
    intent = models.CharField(max_length=100, blank=True)
    language = models.CharField(max_length=10, blank=True)
    started_at = models.DateTimeField()
    last_activity_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    sentiment = models.FloatField(default=0)
    avg_latency_ms = models.PositiveIntegerField(default=0)
    last_utterance = models.TextField(blank=True)
    cost_so_far = models.DecimalField(max_digits=10, decimal_places=4, default=0)
    is_flagged = models.BooleanField(default=False)
    listeners = models.PositiveSmallIntegerField(default=0)
    monitored_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='monitored_calls')
    end_requested_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='ended_live_calls')
    call = models.OneToOneField(Call, on_delete=models.SET_NULL, null=True, blank=True, related_name='live_call')

    class Meta:
        ordering = ['-started_at']

    @property
    def duration_sec(self):
        end = self.ended_at or timezone.now()
        return max(0, int((end - self.started_at).total_seconds()))

    def __str__(self):
        return f"Live {self.provider_call_id} {self.caller_number}"


class LiveCallLine(BaseModel):
    SPEAKER = [('agent', 'Agent'), ('caller', 'Caller'), ('tool', 'Tool')]

    live_call = models.ForeignKey(LiveCall, on_delete=models.CASCADE, related_name='lines')
    speaker = models.CharField(max_length=10, choices=SPEAKER)
    text = models.TextField()
    t = models.FloatField(default=0, help_text='Seconds from call start')

    class Meta:
        ordering = ['live_call', 't']

    def __str__(self):
        return f"{self.live_call_id} {self.speaker} @{self.t}s"


class RoomReservation(BaseModel):
    STATUS = [
        ('pending', 'Pending'), ('confirmed', 'Confirmed'), ('checked_in', 'Checked in'),
        ('checked_out', 'Checked out'), ('cancelled', 'Cancelled'), ('no_show', 'No show'),
    ]
    SOURCE = [('ai', 'AI agent'), ('staff', 'Staff'), ('web', 'Website'), ('ota', 'OTA')]

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='room_reservations')
    room_type = models.ForeignKey(RoomType, on_delete=models.PROTECT, related_name='reservations')
    room = models.ForeignKey(Room, on_delete=models.SET_NULL, null=True, blank=True, related_name='reservations')
    call = models.ForeignKey(Call, on_delete=models.SET_NULL, null=True, blank=True, related_name='room_reservations')
    guest_name = models.CharField(max_length=150)
    phone = PhoneNumberField(blank=True)
    email = models.EmailField(blank=True)
    check_in = models.DateField()
    check_out = models.DateField()
    guests = models.PositiveSmallIntegerField(default=1)
    rate = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    status = models.CharField(max_length=20, choices=STATUS, default='pending')
    source = models.CharField(max_length=20, choices=SOURCE, default='ai')
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ['-check_in']

    @property
    def nights(self):
        return (self.check_out - self.check_in).days

    def __str__(self):
        return f"{self.guest_name} {self.check_in} -> {self.check_out}"


class TableReservation(BaseModel):
    STATUS = [
        ('pending', 'Pending'), ('confirmed', 'Confirmed'), ('arrived', 'Arrived'),
        ('completed', 'Completed'), ('cancelled', 'Cancelled'), ('no_show', 'No show'),
    ]
    SOURCE = [('ai', 'AI agent'), ('staff', 'Staff'), ('web', 'Website'), ('walk_in', 'Walk-in')]

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, related_name='table_reservations')
    table = models.ForeignKey(DiningTable, on_delete=models.SET_NULL, null=True, blank=True, related_name='reservations')
    call = models.ForeignKey(Call, on_delete=models.SET_NULL, null=True, blank=True, related_name='table_reservations')
    guest_name = models.CharField(max_length=150)
    phone = PhoneNumberField(blank=True)
    date = models.DateField()
    time = models.TimeField()
    party_size = models.PositiveSmallIntegerField(default=2)
    duration_min = models.PositiveSmallIntegerField(default=90)
    occasion = models.CharField(max_length=100, blank=True)
    status = models.CharField(max_length=20, choices=STATUS, default='pending')
    source = models.CharField(max_length=20, choices=SOURCE, default='ai')
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ['-date', '-time']

    def __str__(self):
        return f"{self.guest_name} {self.date} {self.time}"


class AgentConfig(BaseModel):
    branch = models.OneToOneField(Branch, on_delete=models.CASCADE, related_name='agent_config')
    agent_name = models.CharField(max_length=100, default='Aatithya')
    greeting = models.TextField(blank=True)
    system_prompt = models.TextField(blank=True)
    voice = models.CharField(max_length=100, blank=True)
    default_language = models.CharField(max_length=10, default='en')
    llm_model = models.CharField(max_length=100, blank=True)
    stt_provider = models.CharField(max_length=100, blank=True)
    tts_provider = models.CharField(max_length=100, blank=True)
    max_call_minutes = models.PositiveSmallIntegerField(default=10)
    transfer_number = PhoneNumberField(blank=True)
    record_calls = models.BooleanField(default=True)
    is_enabled = models.BooleanField(default=True)

    def __str__(self):
        return f"Agent: {self.branch}"


class KnowledgeEntry(BaseModel):
    STATUS = [('draft', 'Draft'), ('published', 'Published')]

    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, null=True, blank=True,
                               related_name='knowledge', help_text='Empty = applies to all branches')
    category = models.CharField(max_length=100)
    title = models.CharField(max_length=200)
    content = models.TextField()
    tags = models.CharField(max_length=200, blank=True)
    status = models.CharField(max_length=20, choices=STATUS, default='draft')
    is_enabled = models.BooleanField(default=True)
    updated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')

    def __str__(self):
        return self.title


class KnowledgeVersion(BaseModel):
    entry = models.ForeignKey(KnowledgeEntry, on_delete=models.CASCADE, related_name='versions')
    title = models.CharField(max_length=200)
    content = models.TextField()
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')

    class Meta:
        ordering = ['-created_at', '-id']

    def __str__(self):
        return f"{self.entry_id} {self.created_at:%Y-%m-%d %H:%M}"


class AgentVersion(BaseModel):
    version = models.PositiveIntegerField(unique=True)
    data = models.TextField()
    note = models.CharField(max_length=200, blank=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')

    class Meta:
        ordering = ['-version']

    def __str__(self):
        return f"Agent v{self.version}"


class ServiceProvider(BaseModel):
    KIND = [('llm', 'LLM'), ('stt', 'Speech to text'), ('tts', 'Text to speech'), ('telephony', 'Telephony'),
            ('dialer', 'Dialer'), ('database', 'Database'), ('storage', 'Storage'), ('jobs', 'Background jobs')]
    STATUS = [('up', 'Up'), ('degraded', 'Degraded'), ('down', 'Down'), ('unknown', 'Unknown')]

    key = models.SlugField(unique=True)
    name = models.CharField(max_length=100)
    kind = models.CharField(max_length=20, choices=KIND)
    provider = models.CharField(max_length=100)
    status = models.CharField(max_length=20, choices=STATUS, default='unknown')
    credits_remaining = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    credits_total = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    credits_unit = models.CharField(max_length=20, blank=True)
    low_credit_threshold = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    latency_threshold_ms = models.PositiveIntegerField(default=1500)
    last_checked = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"{self.name} ({self.kind})"


class ServiceHealthCheck(BaseModel):
    service = models.ForeignKey(ServiceProvider, on_delete=models.CASCADE, related_name='checks')
    checked_at = models.DateTimeField()
    latency_ms = models.PositiveIntegerField(default=0)
    is_ok = models.BooleanField(default=True)
    detail = models.CharField(max_length=300, blank=True)

    class Meta:
        ordering = ['-checked_at']

    def __str__(self):
        return f"{self.service} {self.checked_at:%Y-%m-%d %H:%M}"


class Subscription(BaseModel):
    STATUS = [('trial', 'Trial'), ('active', 'Active'), ('past_due', 'Past due'), ('cancelled', 'Cancelled')]

    plan = models.CharField(max_length=100)
    status = models.CharField(max_length=20, choices=STATUS, default='trial')
    monthly_price = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    included_minutes = models.PositiveIntegerField(default=0)
    starts_on = models.DateField()
    renews_on = models.DateField(null=True, blank=True)

    def __str__(self):
        return f"{self.plan} ({self.status})"


class Invoice(BaseModel):
    STATUS = [('draft', 'Draft'), ('due', 'Due'), ('paid', 'Paid'), ('void', 'Void')]

    subscription = models.ForeignKey(Subscription, on_delete=models.CASCADE, related_name='invoices')
    number = models.CharField(max_length=50, unique=True)
    period_start = models.DateField()
    period_end = models.DateField()
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=10, choices=STATUS, default='due')
    paid_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return self.number


class Setting(BaseModel):
    branch = models.ForeignKey(Branch, on_delete=models.CASCADE, null=True, blank=True,
                               related_name='settings', help_text='Empty = global setting')
    key = models.CharField(max_length=100)
    value = models.TextField(blank=True)

    class Meta:
        unique_together = [('branch', 'key')]

    def __str__(self):
        return self.key


class AuditLog(BaseModel):
    user = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name='audit_logs')
    action = models.CharField(max_length=50)
    model_name = models.CharField(max_length=100)
    object_id = models.CharField(max_length=200, blank=True)
    branch = models.ForeignKey(Branch, on_delete=models.SET_NULL, null=True, blank=True, related_name='audit_logs')
    description = models.TextField(blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.action} {self.model_name} {self.object_id}"