from allauth.socialaccount.forms import DisconnectForm
from allauth.socialaccount.models import SocialAccount
from django.conf import settings
from django.contrib import messages
from django.contrib.auth.decorators import login_required
from django.http import HttpResponseBadRequest
from django.shortcuts import get_object_or_404, redirect, render
from django.views.decorators.http import require_POST
from django.views.decorators.debug import sensitive_post_parameters


def features(request):
    return {"google_enabled": settings.GOOGLE_AUTH_ENABLED, "github_enabled": settings.GITHUB_AUTH_ENABLED, "email_ready": settings.CHESSLEAF_EMAIL_READY}


def social(request, provider, callback=False):
    if not getattr(settings, provider.upper() + "_AUTH_ENABLED"):
        messages.info(request, "This sign-in method is not available. Use your username and password.")
        return redirect("account_login")
    if provider == "google":
        from allauth.socialaccount.providers.google import views
    else:
        from allauth.socialaccount.providers.github import views
    return (views.oauth2_callback if callback else views.oauth2_login)(request)


def reset_password(request):
    if not settings.CHESSLEAF_EMAIL_READY:
        messages.info(request, "Email recovery is not available. Use a connected sign-in method or contact the server owner.")
        return redirect("account_login")
    from allauth.account.views import password_reset
    return password_reset(request)


@login_required
def profile(request):
    from . import cloud
    return render(request, "account/profile.html", {"connections": SocialAccount.objects.filter(user=request.user), "legacy_available": cloud.legacy_available()})


@login_required
@require_POST
def disconnect(request, provider):
    if provider not in {"google", "github"}:
        return HttpResponseBadRequest("Unsupported provider.")
    account = get_object_or_404(SocialAccount, user=request.user, provider=provider)
    form = DisconnectForm(data={"account": account.pk}, request=request)
    if form.is_valid():
        form.save()
        messages.success(request, "Sign-in method disconnected.")
    else:
        messages.error(request, "Keep a password or another sign-in method before disconnecting this account.")
    return redirect("chessleaf_profile")


@login_required
@require_POST
@sensitive_post_parameters("library_password")
def import_library(request):
    from . import cloud
    from allauth.core.ratelimit import consume_or_429
    limited = consume_or_429(request, action="legacy_import", user=request.user)
    if limited is not None:
        return limited
    try:
        cloud.claim_legacy(str(request.user.pk), request.POST.get("library_password", ""))
    except (ValueError, RuntimeError) as exc:
        messages.error(request, str(exc))
        return redirect("chessleaf_profile")
    messages.success(request, "Your previous library and saved work now belong to this account.")
    return redirect("/")
