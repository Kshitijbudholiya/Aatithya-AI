import random
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from ...models import (
    Branch, InboundNumber, RoomType, Room, DiningTable, Permission, Role, User,
    Call, TranscriptLine, LiveCall, LiveCallLine, RoomReservation, TableReservation,
    AgentConfig, KnowledgeEntry, KnowledgeVersion, AgentVersion, ServiceProvider, ServiceHealthCheck,
    Subscription, Invoice, Setting, AuditLog,
)
from ...services import rag

DEFAULT_PASSWORD = 'Admin@12345'

KB = [
    ('policy', 'Check-in and check-out time', 'Standard check-in time is 2 PM and check-out time is 11 AM. Early check-in from 10 AM and late check-out until 2 PM are subject to availability on the day and may carry a half-day charge. Guests arriving before 2 PM can leave their luggage with the front desk free of charge.', 'check-in,check-out,early,late,timing'),
    ('policy', 'Cancellation and refund policy', 'Room bookings can be cancelled free of charge up to 48 hours before check-in. Within 48 hours the first night is charged. No-shows are charged the full first night. Refunds are returned to the original payment method within 5 to 7 working days. Table reservations can be cancelled any time up to 2 hours before the booked time.', 'cancel,refund,no-show'),
    ('policy', 'Booking and ID requirements', 'A valid photo ID is mandatory for every adult guest at check-in: Aadhaar, passport, driving licence or voter ID. Foreign nationals must present a passport and a valid visa. A booking is confirmed once the guest name and a contact number are on file; a card or UPI advance of one night is collected at check-in.', 'id,passport,aadhaar,advance,payment'),
    ('policy', 'Children, extra guests and pets', 'Children up to 6 years stay free in the existing bedding. Children between 6 and 12 years can be accommodated in an extra bed at a charge. Every room has a stated maximum occupancy that includes children above 6. Pets are not allowed inside the rooms or the restaurant.', 'children,kids,extra bed,pets,occupancy'),
    ('policy', 'Payment methods', 'We accept cash, all major debit and credit cards, UPI and net banking. GST invoices are provided on request at check-out; please share the GST number at check-in.', 'payment,card,upi,gst,invoice'),
    ('room', 'Standard room', 'Standard rooms are 250 square feet with a queen bed, air conditioning, a 40 inch smart TV, a work desk, a kettle with tea and coffee, and an attached bathroom with a rain shower. Maximum two adults and one child. Breakfast for two is included in the rate.', 'standard,room,queen bed'),
    ('room', 'Deluxe room', 'Deluxe rooms are 350 square feet with a king bed or twin beds, a sitting corner, a city or garden view, a mini fridge and a bathtub. Maximum three guests; an extra bed can be added. Breakfast for two is included in the rate.', 'deluxe,room,king bed,view'),
    ('room', 'Suite', 'Suites are 600 square feet with a separate living room, a king bedroom, a dining table for four, a coffee machine and a large bathroom with a bathtub. Maximum four guests including children. Includes breakfast for all guests and complimentary evening tea.', 'suite,room,family,living room'),
    ('room', 'Extra bed and room services', 'An extra bed can be added in Deluxe rooms and Suites for a nominal nightly charge. Cots for infants are free. Room service is available from 7 AM to 11 PM and housekeeping is available all day on request. Laundry picked up before 10 AM is returned by evening.', 'extra bed,cot,room service,laundry,housekeeping'),
    ('amenity', 'Wi-Fi and business services', 'Complimentary high-speed Wi-Fi is available in all rooms and public areas. The business corner near the lobby has a printer and scanner, free for the first ten pages per day. Meeting rooms can be booked in advance for up to twenty people.', 'wifi,internet,printer,business,meeting'),
    ('amenity', 'Swimming pool', 'The rooftop swimming pool is open every day from 6 AM to 9 PM. Towels are provided at the pool. Children must be accompanied by an adult. The pool is closed for cleaning on Tuesdays between 2 PM and 4 PM.', 'pool,swimming,towel'),
    ('amenity', 'Gym and spa', 'The gym is open 24 hours for in-house guests. The spa is open from 10 AM to 9 PM with massages, steam and sauna; appointments are recommended and can be booked through the front desk. Spa services are charged separately.', 'gym,spa,massage,sauna,fitness'),
    ('amenity', 'Parking and airport transfer', 'Free valet parking is available for in-house guests and for diners at the restaurant. Airport pickup and drop can be arranged at a fixed fee; please share the flight details at least 24 hours before arrival. Electric vehicle charging is available on request.', 'parking,valet,airport,transfer,taxi,ev'),
    ('amenity', 'Banquet and events', 'We host weddings, birthday parties, corporate dinners and conferences in our banquet hall for up to 150 guests. Custom menus, decoration and music can be arranged. For event enquiries and quotations, the events team will call the guest back within one working day.', 'banquet,event,wedding,party,conference'),
    ('menu', 'Restaurant timings', 'The restaurant serves breakfast from 7 AM to 10:30 AM, lunch from 12:30 PM to 3 PM, and dinner from 7 PM to 11 PM. The kitchen takes its last order 30 minutes before closing. The bar opens at 12 noon and closes at 11:30 PM.', 'restaurant,timing,breakfast,lunch,dinner,hours'),
    ('menu', 'Vegetarian, Jain and vegan food', 'All menus have a wide vegetarian range. Jain food without onion, garlic and root vegetables, and vegan dishes, are available on request; please tell the server or mention it while booking a table. The kitchen is not completely allergen-free, so guests with severe allergies should inform us in advance.', 'vegetarian,jain,vegan,allergy,pure veg'),
    ('menu', 'Signature dishes', 'Popular dishes include Dal Bukhara, Butter Chicken, Paneer Lababdar, Laal Maas, Hyderabadi Dum Biryani and the Awadhi Veg Galouti. Desserts to try are Gulab Jamun with rabri and the warm Moong Dal Halwa. The chef\'s tasting menu is available at dinner for a minimum of two guests.', 'menu,dishes,biryani,paneer,dessert,chef,tasting'),
    ('menu', 'Breakfast buffet', 'The breakfast buffet is served from 7 AM to 10:30 AM with Indian and continental options: poha, paratha, idli sambar, eggs to order, fresh fruit, cereals and juices. It is included for room guests and can be added for walk-in guests at a fixed price per person.', 'breakfast,buffet,included'),
    ('menu', 'Table reservations', 'Tables can be reserved up to 30 days in advance and are held for 15 minutes after the booked time. We have indoor, outdoor and private dining areas. Groups above 10 guests need approval from the restaurant manager. Please mention special occasions such as birthdays so we can arrange a cake or decoration.', 'table,reservation,booking,private,outdoor,indoor,group'),
    ('offer', 'Weekend and long-stay offers', 'Stay two nights on a weekend and get a complimentary dinner for two at the restaurant. Stays of five nights or more receive 10 percent off the room rate. Offers cannot be combined and are subject to availability; the current offers can be confirmed by the front desk.', 'offer,discount,weekend,long stay,dinner'),
    ('offer', 'Birthday and anniversary celebrations', 'For birthdays and anniversaries we can arrange a cake, flowers and a decorated table or room at an additional charge. Please inform us at least one day before. A complimentary dessert is served to celebrating guests at dinner.', 'birthday,anniversary,celebration,cake,decoration'),
    ('directions', 'Location and how to reach', 'We are in the city centre, ten minutes from the main railway station and about thirty minutes from the airport. Auto-rickshaws, taxis and app cabs are easily available. The front desk can share the exact address and a map link by SMS on request.', 'location,address,directions,station,airport,landmark'),
    ('directions', 'Nearby places to visit', 'Popular places near the hotel include the old city market, the fort and the city palace, all within a short drive. The concierge desk can arrange a local sightseeing taxi or a guided tour for a half or full day.', 'sightseeing,tour,fort,market,nearby,taxi'),
    ('faq', 'Contacting the hotel and human staff', 'The front desk is staffed 24 hours. If a guest needs something the assistant cannot do, such as a complaint, a group event quotation or a special arrangement, the assistant should offer to take a message and have the duty manager call back.', 'contact,manager,complaint,callback,human'),
    ('faq', 'Lost and found', 'Items left behind are kept for 30 days. Guests can call the front desk with their room number, check-out date and a description of the item, and we will arrange pick-up or courier at the guest\'s cost.', 'lost,found,left behind,courier'),
    ('faq', 'Accessibility', 'The hotel has lifts to all floors, a ramp at the main entrance, and accessible rooms on the ground floor on request. Wheelchairs are available at the front desk free of charge.', 'accessibility,wheelchair,lift,disabled'),
    ('other', 'होटल की जानकारी (हिंदी)', 'चेक-इन का समय दोपहर दो बजे और चेक-आउट का समय सुबह ग्यारह बजे है। रेस्टोरेंट सुबह सात बजे से साढ़े दस बजे तक नाश्ता, दोपहर साढ़े बारह से तीन बजे तक लंच और शाम सात से रात ग्यारह बजे तक डिनर परोसता है। होटल में मुफ़्त वाई-फ़ाई, पार्किंग और रूफ़टॉप स्विमिंग पूल की सुविधा है।', 'हिंदी,चेक-इन,चेक-आउट,नाश्ता,डिनर,वाई-फ़ाई'),
    ('other', 'कैंसिलेशन और बुकिंग (हिंदी)', 'चेक-इन से अड़तालीस घंटे पहले तक बुकिंग मुफ़्त कैंसिल की जा सकती है। उसके बाद पहली रात का शुल्क लगता है। टेबल बुकिंग तय समय से दो घंटे पहले तक कैंसिल हो सकती है। बुकिंग के लिए नाम और फ़ोन नंबर ज़रूरी है और चेक-इन पर फ़ोटो आईडी दिखानी होगी।', 'हिंदी,कैंसिल,बुकिंग,आईडी,टेबल'),
]

MODULES = [m for m, _ in Permission.MODULES]
ALL_ACTIONS = [a for a, _ in Permission.ACTIONS]
ROLE_DEFS = [
    ('super_admin', 'Super Admin', 'Full access to everything, all branches.', True,
     {m: list(ALL_ACTIONS) for m in MODULES}),
    ('manager', 'Branch Manager', 'Runs the branches they are assigned to.', False, {
        'dashboard': ['view', 'export'], 'agent': ['view'], 'calls': ['view', 'edit'],
        'live': ['view', 'listen', 'end'], 'branches': ['view', 'edit'], 'kb': ['view', 'edit', 'delete'],
        'room_res': ['view', 'edit', 'delete'], 'table_res': ['view', 'edit', 'delete'], 'health': ['view'],
        'users': ['view', 'edit'], 'settings': ['view', 'edit'], 'audit': ['view'], 'billing': ['view']}),
    ('front_desk', 'Front Desk', 'Handles reservations and watches live calls.', False, {
        'dashboard': ['view'], 'calls': ['view'], 'live': ['view', 'listen'], 'kb': ['view'],
        'room_res': ['view', 'edit'], 'table_res': ['view', 'edit'], 'settings': ['view', 'edit']}),
    ('analyst', 'Analyst', 'Read-only reports.', False, {
        'dashboard': ['view', 'export'], 'calls': ['view'], 'kb': ['view'], 'room_res': ['view'],
        'table_res': ['view'], 'billing': ['view'], 'audit': ['view'], 'settings': ['view', 'edit']}),
]

SERVICES = [
    ('openai-llm', 'Language model', 'llm', 'OpenAI', 'credits', 250, 500, 120),
    ('deepgram-stt', 'Speech to text', 'stt', 'Deepgram', 'minutes', 1800, 3000, 40),
    ('eleven-tts', 'Text to speech', 'tts', 'ElevenLabs', 'characters', 40000, 100000, 60),
    ('twilio-tel', 'Telephony', 'telephony', 'Twilio', 'INR', 3200, 5000, 25),
]


class Command(BaseCommand):
    help = 'Seed roles, logins and a starter knowledge base for Aatithya AI.'

    def add_arguments(self, parser):
        parser.add_argument('--clear', action='store_true',
                            help='Delete ALL existing rows of the Aatithya models before seeding.')
        parser.add_argument('--seed', type=int, default=42, help='Random seed for the dummy service health history.')

    def make_user(self, first, last, email, phone, role):
        return User.objects.get_or_create(email=email, defaults=dict(
            firstName=first, lastName=last, phone=phone, role=Role.objects.get(key=role),
            password=make_password(DEFAULT_PASSWORD)))[0]

    @transaction.atomic
    def handle(self, *args, **opts):
        self.rng = random.Random(opts['seed'])
        self.now = timezone.now()

        if opts['clear']:
            self.clear()
        elif Role.objects.exists():
            self.stdout.write(self.style.WARNING('Roles already exist - nothing seeded. Use --clear to wipe and reseed.'))
            return

        self.seed_roles()
        owner = self.seed_users()
        entries = self.seed_knowledge(owner)
        self.seed_services()
        index = [rag.safe_upsert(e) for e in entries]
        KnowledgeEntry.objects.filter(id__in=[e.id for e, ok in zip(entries, index) if not ok]).update(status='draft')

        self.stdout.write(self.style.SUCCESS('Seed complete.'))
        self.stdout.write(f"  Roles: {Role.objects.count()}   Users: {User.objects.count()}   "
                          f"Knowledge entries: {len(entries)} ({sum(index)} indexed)")
        self.stdout.write(f"  Login with owner@aatithya.com / {DEFAULT_PASSWORD}")
        if not all(index):
            self.stdout.write(self.style.WARNING('  Some entries were not indexed. Fix the RAG settings and run: python manage.py sync_kb'))

    def clear(self):
        for model in (AgentVersion, KnowledgeVersion, AuditLog, Setting, Invoice, Subscription, ServiceHealthCheck, ServiceProvider,
                      KnowledgeEntry, AgentConfig, TableReservation, RoomReservation, TranscriptLine,
                      LiveCallLine, LiveCall, Call, DiningTable, Room, RoomType, InboundNumber, User, Role, Permission, Branch):
            model.objects.all().delete()
        self.stdout.write(self.style.WARNING('Existing data cleared.'))

    def seed_roles(self):
        perms = {}
        for m, m_label in Permission.MODULES:
            for a, a_label in Permission.ACTIONS:
                perms[(m, a)] = Permission.objects.create(module=m, action=a, description=f"{a_label} - {m_label}")
        for key, name, desc, all_branches, grants in ROLE_DEFS:
            role = Role.objects.create(key=key, name=name, description=desc, all_branches=all_branches,
                                       is_system=True)
            role.permissions.set([perms[(m, a)] for m, acts in grants.items() for a in acts])
        self.stdout.write(f"  {Permission.objects.count()} permissions, {Role.objects.count()} roles")

    def seed_users(self):
        owner = self.make_user('Aatithya', 'Owner', 'owner@aatithya.com', '+919800000001', 'super_admin')
        self.make_user('Admin', 'User', 'admin@aatithya.com', '+919800000002', 'super_admin')
        self.make_user('Branch', 'Manager', 'manager@aatithya.com', '+919800000010', 'manager')
        self.make_user('Front', 'Desk', 'desk@aatithya.com', '+919800000020', 'front_desk')
        self.make_user('Report', 'Analyst', 'analyst@aatithya.com', '+919800000030', 'analyst')
        self.stdout.write(f"  {User.objects.count()} users (password for all: {DEFAULT_PASSWORD})")
        return owner

    def seed_knowledge(self, owner):
        entries = []
        for category, title, content, tags in KB:
            e = KnowledgeEntry.objects.create(branch=None, category=category, title=title, content=content, tags=tags,
                                              status='published', updated_by=owner)
            KnowledgeVersion.objects.create(entry=e, title=title, content=content, created_by=owner)
            entries.append(e)
        return entries

    def seed_services(self):
        for key, name, kind, provider, unit, left, total, latency in SERVICES:
            svc = ServiceProvider.objects.create(
                key=key, name=name, kind=kind, provider=provider, status='up',
                credits_remaining=Decimal(left), credits_total=Decimal(total), credits_unit=unit,
                low_credit_threshold=Decimal('10'), latency_threshold_ms=latency * 4,
                last_checked=self.now)
            for h in range(48):
                ok = self.rng.random() > 0.04
                ServiceHealthCheck.objects.create(
                    service=svc, checked_at=self.now - timedelta(minutes=30 * h), is_ok=ok,
                    latency_ms=int(latency * self.rng.uniform(0.6, 1.6)) if ok else 0,
                    detail='' if ok else 'Timeout')
        low = ServiceProvider.objects.get(key='eleven-tts')
        low.status, low.credits_remaining = 'degraded', Decimal('6500')
        low.save()
