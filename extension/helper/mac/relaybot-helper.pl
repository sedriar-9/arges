#!/usr/bin/perl
# relaybot. profile helper (macOS / Linux).
# Chrome starts this when the extension asks to open a mail. It finds the Chrome
# profile that is signed in to the student's Gmail and opens the link there.
# It only reads Chrome's profile list; it never reads mail, cookies or passwords.
use strict;
use warnings;
use JSON::PP;

binmode STDIN;
binmode STDOUT;
my $json = JSON::PP->new->utf8->canonical;

sub user_data_dir {
  return $ENV{RELAYBOT_CHROME_DIR} if $ENV{RELAYBOT_CHROME_DIR};
  return "$ENV{HOME}/Library/Application Support/Google/Chrome" if $^O eq 'darwin';
  return "$ENV{HOME}/.config/google-chrome";
}

sub read_file {
  my ($path) = @_;
  open(my $fh, '<:raw', $path) or return undef;
  local $/;
  my $data = <$fh>;
  close $fh;
  return $data;
}

sub read_message {
  my $len_bytes = '';
  my $got = read(STDIN, $len_bytes, 4);
  exit 0 unless defined $got && $got == 4;
  my $len = unpack('V', $len_bytes);
  my $buf = '';
  while (length($buf) < $len) {
    my $n = read(STDIN, $buf, $len - length($buf), length($buf));
    last unless $n;
  }
  return $json->decode($buf);
}

sub send_message {
  my $out = $json->encode($_[0]);
  print STDOUT pack('V', length($out)) . $out;
  STDOUT->flush();
}

# [{ dir, name, emails: [...] }] for every Chrome profile.
sub profiles {
  my $dir = user_data_dir();
  my $raw = read_file("$dir/Local State");
  die "Couldn't find Chrome's profiles in $dir\n" unless defined $raw;
  my $state = $json->decode($raw);
  my $cache = $state->{profile}{info_cache} || {};
  my @out;
  for my $p (sort keys %$cache) {
    my %emails;
    my $info = $cache->{$p} || {};
    $emails{lc $info->{user_name}} = 1 if $info->{user_name};
    # Also every Google account signed in on the web in that profile.
    my $prefs_raw = read_file("$dir/$p/Preferences");
    if (defined $prefs_raw) {
      my $prefs = eval { $json->decode($prefs_raw) };
      for my $acc (@{ ($prefs && $prefs->{account_info}) || [] }) {
        $emails{lc $acc->{email}} = 1 if ref $acc eq 'HASH' && $acc->{email};
      }
    }
    push @out, { dir => $p, name => ($info->{name} || $p), emails => [sort keys %emails] };
  }
  return \@out;
}

sub open_in_profile {
  my ($dir, $url) = @_;
  if ($^O eq 'darwin') {
    system('open', '-na', 'Google Chrome', '--args', "--profile-directory=$dir", $url) == 0
      or die "Couldn't start Chrome\n";
    return;
  }
  my $pid = fork();
  die "Couldn't start Chrome\n" unless defined $pid;
  if ($pid == 0) {
    open(STDIN, '<', '/dev/null'); open(STDOUT, '>', '/dev/null'); open(STDERR, '>', '/dev/null');
    exec($ENV{RELAYBOT_CHROME_BIN} || 'google-chrome', "--profile-directory=$dir", $url);
    exit 1;
  }
}

my $msg = eval { read_message() };
if (!$msg) { send_message({ ok => JSON::PP::false, error => 'Bad message' }); exit 0; }

my $reply = eval {
  my $action = $msg->{action} || '';
  if ($action eq 'profiles') {
    return { ok => JSON::PP::true, profiles => profiles() };
  }
  if ($action eq 'open') {
    my $email = lc($msg->{email} || '');
    my $url = $msg->{url} || '';
    die "Only Gmail links can be opened\n" unless $url =~ m{\Ahttps://mail\.google\.com/[^\s"'<>]*\z};
    my ($match) = grep { my $p = $_; grep { $_ eq $email } @{ $p->{emails} } } @{ profiles() };
    return { ok => JSON::PP::false, error => "No Chrome profile is signed in to $email" } unless $match;
    die "Unexpected profile folder\n" unless $match->{dir} =~ /\A[\w .-]+\z/;
    open_in_profile($match->{dir}, $url);
    return { ok => JSON::PP::true, profile => $match->{name} };
  }
  if ($action eq 'ping') { return { ok => JSON::PP::true }; }
  die "Unknown action\n";
};
if (!$reply) { my $e = $@ || 'Unknown error'; chomp $e; $reply = { ok => JSON::PP::false, error => $e }; }
send_message($reply);
