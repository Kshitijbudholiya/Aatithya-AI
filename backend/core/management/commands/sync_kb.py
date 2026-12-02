from django.core.management.base import BaseCommand

from ...services import rag


class Command(BaseCommand):
    help = "Rebuild the Chroma knowledge index from the published knowledge base entries"

    def handle(self, *args, **options):
        result = rag.sync_all()
        self.stdout.write(self.style.SUCCESS(f"Indexed {result['indexed']} entries, removed {result['removed']} stale"))
