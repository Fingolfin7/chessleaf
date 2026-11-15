"""Explicit social linking policy adapted from AutumnWeb/users/adapters.py."""
from allauth.account.adapter import DefaultAccountAdapter
from allauth.core.exceptions import ImmediateHttpResponse
from allauth.socialaccount.adapter import DefaultSocialAccountAdapter
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.shortcuts import redirect
from django.urls import reverse


class ChessleafAccountAdapter(DefaultAccountAdapter):
    def is_open_for_signup(self, request):
        return True


class ChessleafSocialAccountAdapter(DefaultSocialAccountAdapter):
    def is_open_for_signup(self, request, sociallogin):
        return True

    def get_connect_redirect_url(self, request, socialaccount):
        return reverse("chessleaf_profile")

    def pre_social_login(self, request, sociallogin):
        if sociallogin.is_existing or request.user.is_authenticated:
            return
        emails = {address.email.strip() for address in sociallogin.email_addresses if address.verified and address.email}
        if any(get_user_model().objects.filter(email__iexact=email).exists() for email in emails):
            messages.info(request, "An account already uses that email. Sign in with your password, then connect this provider from your account settings.")
            raise ImmediateHttpResponse(redirect("account_login"))
