from django.contrib import admin
from .models import (
    Branch, InboundNumber, RoomType, Room, DiningTable, Permission, Role, User,
    Call, TranscriptLine, LiveCall, LiveCallLine, RoomReservation, TableReservation,
    AgentConfig, KnowledgeEntry, KnowledgeVersion, AgentVersion, ServiceProvider, ServiceHealthCheck,
    Subscription, Invoice, Setting, AuditLog,
)

COMMON_RO = ['id', 'created_at', 'updated_at']


@admin.register(Branch)
class BranchAdmin(admin.ModelAdmin):
    list_display = ['id', 'name', 'kind', 'city', 'state', 'phone', 'status', 'flags', 'created_at']
    search_fields = ['name', 'city', 'state', 'phone']
    list_filter = ['kind', 'status', 'state', 'flags', 'created_at']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(InboundNumber)
class InboundNumberAdmin(admin.ModelAdmin):
    list_display = ['id', 'number', 'branch', 'label', 'provider', 'is_active', 'flags', 'created_at']
    search_fields = ['number', 'label', 'branch__name']
    list_filter = ['provider', 'is_active', 'flags', 'branch']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(RoomType)
class RoomTypeAdmin(admin.ModelAdmin):
    list_display = ['id', 'name', 'branch', 'rate', 'capacity', 'flags', 'created_at']
    search_fields = ['name', 'branch__name']
    list_filter = ['branch', 'flags', 'created_at']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(Room)
class RoomAdmin(admin.ModelAdmin):
    list_display = ['id', 'number', 'branch', 'room_type', 'floor', 'status', 'flags', 'created_at']
    search_fields = ['number', 'branch__name']
    list_filter = ['branch', 'room_type', 'status', 'flags']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(DiningTable)
class DiningTableAdmin(admin.ModelAdmin):
    list_display = ['id', 'name', 'branch', 'seats', 'zone', 'is_active', 'flags', 'created_at']
    search_fields = ['name', 'zone', 'branch__name']
    list_filter = ['branch', 'zone', 'is_active', 'flags']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(Permission)
class PermissionAdmin(admin.ModelAdmin):
    list_display = ['id', 'module', 'action', 'description', 'flags', 'created_at']
    search_fields = ['module', 'action', 'description']
    list_filter = ['module', 'action', 'flags']
    ordering = ['module', 'action']
    readonly_fields = COMMON_RO


@admin.register(Role)
class RoleAdmin(admin.ModelAdmin):
    list_display = ['id', 'name', 'key', 'all_branches', 'is_system', 'permission_count', 'flags', 'created_at']
    search_fields = ['name', 'key', 'description']
    list_filter = ['all_branches', 'is_system', 'flags', 'created_at']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO
    filter_horizontal = ['permissions']

    @admin.display(description='Permissions')
    def permission_count(self, obj):
        return obj.permissions.count()


@admin.register(User)
class UserAdmin(admin.ModelAdmin):
    list_display = ['id', 'firstName', 'lastName', 'email',
                    'phone', 'role', 'is_active', 'flags', 'created_at']
    search_fields = ['firstName', 'lastName', 'email', 'phone']
    list_filter = ['role', 'is_active', 'flags', 'created_at']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = ['last_login', 'created_at', 'updated_at']
    filter_horizontal = ['branches', 'extra_permissions']


class TranscriptLineInline(admin.TabularInline):
    model = TranscriptLine
    extra = 0
    fields = ['speaker', 'text', 't', 'flags']


@admin.register(Call)
class CallAdmin(admin.ModelAdmin):
    list_display = ['id', 'caller_number', 'caller_name', 'branch', 'direction', 'status',
                    'outcome', 'duration_sec', 'is_flagged', 'flags', 'started_at']
    search_fields = ['caller_number', 'caller_name', 'summary', 'tags']
    list_filter = ['branch', 'direction', 'status', 'outcome', 'language', 'is_flagged', 'flags', 'started_at']
    ordering = ['-started_at', '-created_at']
    readonly_fields = COMMON_RO
    inlines = [TranscriptLineInline]


@admin.register(TranscriptLine)
class TranscriptLineAdmin(admin.ModelAdmin):
    list_display = ['id', 'call', 'speaker', 't', 'flags', 'created_at']
    search_fields = ['text', 'call__caller_number']
    list_filter = ['speaker', 'flags']
    ordering = ['call', 't']
    readonly_fields = COMMON_RO


class LiveCallLineInline(admin.TabularInline):
    model = LiveCallLine
    extra = 0
    fields = ['speaker', 'text', 't', 'flags']


@admin.register(LiveCall)
class LiveCallAdmin(admin.ModelAdmin):
    list_display = ['id', 'provider_call_id', 'caller_number', 'caller_name', 'branch', 'direction', 'state',
                    'listeners', 'is_flagged', 'flags', 'started_at']
    search_fields = ['provider_call_id', 'caller_number', 'caller_name', 'last_utterance']
    list_filter = ['branch', 'direction', 'state', 'language', 'is_flagged', 'flags', 'started_at']
    ordering = ['-started_at', '-created_at']
    readonly_fields = COMMON_RO
    inlines = [LiveCallLineInline]


@admin.register(LiveCallLine)
class LiveCallLineAdmin(admin.ModelAdmin):
    list_display = ['id', 'live_call', 'speaker', 't', 'flags', 'created_at']
    search_fields = ['text', 'live_call__caller_number']
    list_filter = ['speaker', 'flags']
    ordering = ['live_call', 't']
    readonly_fields = COMMON_RO


@admin.register(RoomReservation)
class RoomReservationAdmin(admin.ModelAdmin):
    list_display = ['id', 'guest_name', 'phone', 'branch', 'room_type', 'room', 'check_in',
                    'check_out', 'status', 'source', 'flags', 'created_at']
    search_fields = ['guest_name', 'phone', 'email']
    list_filter = ['branch', 'room_type', 'status', 'source', 'flags', 'check_in']
    ordering = ['-check_in', '-created_at']
    readonly_fields = COMMON_RO


@admin.register(TableReservation)
class TableReservationAdmin(admin.ModelAdmin):
    list_display = ['id', 'guest_name', 'phone', 'branch', 'table', 'date', 'time',
                    'party_size', 'status', 'source', 'flags', 'created_at']
    search_fields = ['guest_name', 'phone', 'occasion']
    list_filter = ['branch', 'status', 'source', 'flags', 'date']
    ordering = ['-date', '-time']
    readonly_fields = COMMON_RO


@admin.register(AgentConfig)
class AgentConfigAdmin(admin.ModelAdmin):
    list_display = ['id', 'branch', 'agent_name', 'default_language', 'voice',
                    'is_enabled', 'record_calls', 'flags', 'updated_at']
    search_fields = ['agent_name', 'branch__name']
    list_filter = ['default_language', 'is_enabled', 'record_calls', 'flags']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(KnowledgeEntry)
class KnowledgeEntryAdmin(admin.ModelAdmin):
    list_display = ['id', 'title', 'category', 'branch', 'status', 'is_enabled', 'flags', 'updated_at']
    search_fields = ['title', 'content', 'tags']
    list_filter = ['category', 'branch', 'status', 'is_enabled', 'flags']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(ServiceProvider)
class ServiceProviderAdmin(admin.ModelAdmin):
    list_display = ['id', 'key', 'name', 'kind', 'provider', 'status',
                    'credits_remaining', 'last_checked', 'flags']
    search_fields = ['key', 'name', 'provider']
    list_filter = ['kind', 'status', 'flags']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(ServiceHealthCheck)
class ServiceHealthCheckAdmin(admin.ModelAdmin):
    list_display = ['id', 'service', 'checked_at', 'latency_ms', 'is_ok', 'flags']
    search_fields = ['service__name', 'detail']
    list_filter = ['service', 'is_ok', 'flags', 'checked_at']
    ordering = ['-checked_at']
    readonly_fields = COMMON_RO


@admin.register(Subscription)
class SubscriptionAdmin(admin.ModelAdmin):
    list_display = ['id', 'plan', 'status', 'monthly_price', 'included_minutes',
                    'starts_on', 'renews_on', 'flags']
    search_fields = ['plan']
    list_filter = ['status', 'flags', 'starts_on']
    ordering = ['-created_at', '-updated_at']
    readonly_fields = COMMON_RO


@admin.register(Invoice)
class InvoiceAdmin(admin.ModelAdmin):
    list_display = ['id', 'number', 'subscription', 'period_start', 'period_end',
                    'amount', 'status', 'paid_at', 'flags']
    search_fields = ['number']
    list_filter = ['status', 'flags', 'period_start']
    ordering = ['-period_start', '-created_at']
    readonly_fields = COMMON_RO


@admin.register(Setting)
class SettingAdmin(admin.ModelAdmin):
    list_display = ['id', 'key', 'value', 'branch', 'flags', 'updated_at']
    search_fields = ['key', 'value']
    list_filter = ['branch', 'flags']
    ordering = ['key']
    readonly_fields = COMMON_RO


@admin.register(AuditLog)
class AuditLogAdmin(admin.ModelAdmin):
    list_display = ['id', 'user', 'action', 'model_name', 'object_id', 'branch', 'ip_address', 'flags', 'created_at']
    search_fields = ['action', 'model_name', 'object_id', 'description', 'user__email']
    list_filter = ['action', 'model_name', 'flags', 'created_at']
    ordering = ['-created_at']
    readonly_fields = COMMON_RO

@admin.register(KnowledgeVersion)
class KnowledgeVersionAdmin(admin.ModelAdmin):
    list_display = ['id', 'entry', 'title', 'created_by', 'flags', 'created_at']
    search_fields = ['title', 'content']
    list_filter = ['flags']
    readonly_fields = COMMON_RO


@admin.register(AgentVersion)
class AgentVersionAdmin(admin.ModelAdmin):
    list_display = ['id', 'version', 'note', 'created_by', 'flags', 'created_at']
    list_filter = ['flags']
    ordering = ['-version']
    readonly_fields = COMMON_RO
