from django.conf import settings
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework.exceptions import AuthenticationFailed
from .models import User


class CustomJWTAuthentication(JWTAuthentication):
    """
    Authenticate JWTs against core.User instead of Django's auth.User.
    """

    def get_user(self, validated_token):
        user_id = validated_token.get(getattr(settings, "SIMPLE_JWT", {}).get("USER_ID_CLAIM", "user_id"))

        if user_id is None:
            raise AuthenticationFailed(
                "Token does not contain a user ID.",
                code="user_not_found",
            )

        try:
            user = User.objects.get(
                id=user_id,
                flags="c",
            )
        except (User.DoesNotExist, ValueError, TypeError):
            raise AuthenticationFailed(
                "User not found.",
                code="user_not_found",
            )

        if not user.is_active:
            raise AuthenticationFailed(
                "User account is inactive.",
                code="user_inactive",
            )

        user.is_authenticated = True
        user.is_anonymous = False
        return user