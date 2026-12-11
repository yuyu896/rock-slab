from django.http import HttpResponse
from django.middleware.security import SecurityMiddleware
from django.test import RequestFactory, TestCase, override_settings


class HttpsRedirectTests(TestCase):
    @override_settings(
        ALLOWED_HOSTS=['qhpanpan.top'],
        SECURE_SSL_REDIRECT=True,
        SECURE_PROXY_SSL_HEADER=('HTTP_X_FORWARDED_PROTO', 'https'),
    )
    def test_plain_http_request_redirects_to_https(self):
        middleware = SecurityMiddleware(lambda request: HttpResponse('ok'))
        request = RequestFactory().get('/', HTTP_HOST='qhpanpan.top')

        response = middleware(request)

        self.assertEqual(response.status_code, 301)
        self.assertEqual(response['Location'], 'https://qhpanpan.top/')

    @override_settings(
        SECURE_SSL_REDIRECT=True,
        SECURE_PROXY_SSL_HEADER=('HTTP_X_FORWARDED_PROTO', 'https'),
    )
    def test_forwarded_https_request_does_not_redirect(self):
        middleware = SecurityMiddleware(lambda request: HttpResponse('ok'))
        request = RequestFactory().get(
            '/',
            HTTP_HOST='qhpanpan.top',
            HTTP_X_FORWARDED_PROTO='https',
        )

        response = middleware(request)

        self.assertEqual(response.status_code, 200)
