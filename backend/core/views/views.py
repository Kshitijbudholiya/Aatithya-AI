from django.contrib.auth.hashers import check_password
from django.utils import timezone
from rest_framework.decorators import api_view, authentication_classes, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework import status
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import RefreshToken
from ..models import (
    User
)

def user_payload(user):
    return {
        "id": user.id,
        "email": user.email,
        "first_name": user.firstName,
        "last_name": user.lastName,
        "name": f"{user.firstName} {user.lastName}".strip(),
        "role": user.role.key,
        "role_label": user.role.name,
        "phone": str(user.phone) if user.phone else "",
        "language": user.language,
        "timezone": user.timezone,
        "branches": list(user.branches.filter(flags="c").values_list("id", flat=True)),
        "all_branches": user.all_branches,
        "permissions": sorted(user.permission_codes()),
        "is_active": user.is_active,
        "last_seen": int(user.last_login.timestamp() * 1000) if user.last_login else None,
        "joined": int(user.created_at.timestamp() * 1000),
    }


def fetch_user_by_email(email):
    return User.objects.filter(
        email=email,
        flags='c',
    ).first()


def fetch_user_by_id(id):
    return User.objects.filter(
        id=id,
        flags='c',
    ).first()


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
def loginUser(request):
    email = request.data.get('email')
    password = request.data.get('password')

    if not email or not password:
        return Response({
            "success": False,
            "message": "Email and password are required",
        }, status=status.HTTP_400_BAD_REQUEST)

    user = fetch_user_by_email(email)

    if not user or not check_password(password, user.password):
        return Response({
            "success": False,
            "message": "Invalid email or password",
        }, status=status.HTTP_401_UNAUTHORIZED)

    if not user.is_active:
        return Response({
            "success": False,
            "message": "This account is inactive",
        }, status=status.HTTP_403_FORBIDDEN)

    refresh = RefreshToken.for_user(user)
    access_token = str(refresh.access_token)

    user.last_login = timezone.now()
    user.save(update_fields=['last_login'])
    user_data = user_payload(user)

    return Response({
        "success": True,
        "message": "User logged in successfully",
        "access": access_token,
        "refresh": str(refresh),
        "user": user_data,
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
def refreshToken(request):
    token = request.data.get('refresh')

    if not token:
        return Response({
            "success": False,
            "message": "Refresh token is required",
        }, status=status.HTTP_400_BAD_REQUEST)

    try:
        refresh = RefreshToken(token)
    except TokenError:
        return Response({
            "success": False,
            "message": "Refresh token is invalid or expired",
        }, status=status.HTTP_401_UNAUTHORIZED)

    user = fetch_user_by_id(refresh.get(api_settings.USER_ID_CLAIM))

    if not user or not user.is_active:
        return Response({
            "success": False,
            "message": "User not found or inactive",
        }, status=status.HTTP_401_UNAUTHORIZED)

    return Response({
        "success": True,
        "access": str(refresh.access_token),
    }, status=status.HTTP_200_OK)
