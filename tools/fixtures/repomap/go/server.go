package fixture

// Handler sunucu isteğini karşılar.
func Handler(req string) string {
	return req
}

type Server struct {
	Name string
}
