; A primeira janela já vem com o idioma do Windows marcado; a pessoa confirma ou troca.
!define MUI_LANGDLL_WINDOWTITLE "Nearhand"
!define MUI_LANGDLL_INFO "Language / Idioma / 语言 / Язык"

; Boas-vindas antes de tudo: a pessoa vê o que vai instalar, onde, e só então confirma.
!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend

; Guarda o idioma escolhido, para o app abrir nele.
!macro customInstall
  FileOpen $0 "$INSTDIR\language.txt" w
  FileWrite $0 "$LANGUAGE"
  FileClose $0
!macroend
