from django.urls import include, path
from . import account_views

urlpatterns = [
    path("google/login/", lambda request: account_views.social(request, "google")),
    path("google/login/callback/", lambda request: account_views.social(request, "google", True)),
    path("github/login/", lambda request: account_views.social(request, "github")),
    path("github/login/callback/", lambda request: account_views.social(request, "github", True)),
    path("password/reset/", account_views.reset_password),
    path("profile/", account_views.profile, name="chessleaf_profile"),
    path("disconnect/<str:provider>/", account_views.disconnect, name="chessleaf_disconnect"),
    path("import-library/", account_views.import_library, name="chessleaf_import_library"),
    path("", include("allauth.urls")),
]
